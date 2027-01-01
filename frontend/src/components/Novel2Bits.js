import { useCallback, useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
    ClipboardCheck, Flame, Handshake, QrCode, Scale,
} from "lucide-react";
import { toast } from "sonner";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import MyListingPicker from "@/components/MyListingPicker";

// Novel features round 2 UI: QR deal receipt (dual-confirm),
// joint inspection checklist, community price vote, neighborhood
// heat, structured haggle. No money moves through the platform;
// the haggle floor and vote weights are never shown to buyers,
// and gated aggregates render an honest "not enough data" state.

const btn = "px-3 py-1.5 rounded-full text-xs font-arabic font-bold border transition-colors disabled:opacity-50 min-h-[48px]";
const primaryBtn = `${btn} bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]`;
const ghostBtn = `${btn} bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]`;
const dangerBtn = `${btn} bg-[var(--danger)]/10 text-[var(--danger)] border-[var(--danger)]/40`;
const field = "min-h-[48px] px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] text-sm font-arabic-body text-[var(--text)] w-full";
const card = "bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 space-y-3";
const titleCls = "font-arabic font-bold text-[var(--text)] flex items-center gap-1.5";
const muted = "text-xs font-arabic-body text-[var(--text-muted)]";


// Malformed-payload guards: API rows/props may be null, objects,
// duplicated, or oversized; nothing below may crash render or leak
// into a request. Money stays off-platform (direct classifieds only).
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeText = (v, max) => (typeof v === "string" ? v.trim().slice(0, max)
    : typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : "");
const safeId = (v) => safeText(v, 128);
const clip = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const safeNum = (v, min, max) => (typeof v === "number" && Number.isFinite(v)
    && v >= min && v <= max ? v : null);
const safeInt = (v, min, max) => {
    const n = safeNum(v, min, max);
    return n === null ? null : Math.floor(n);
};
function rowsOf(data) {
    return Array.isArray(data) ? data
        : isRecord(data) && Array.isArray(data.items) ? data.items : [];
}
function normUser(raw) {
    if (!isRecord(raw)) return null;
    const id = safeId(raw.id);
    return id ? { id } : null;
}
function normListing(raw) {
    if (!isRecord(raw)) return { id: "", country_code: "", user_id: "",
        seller: { id: "" }, category: "", city: "", price: "",
        title: "", currency: "" };
    return { id: safeId(raw.id), country_code: safeText(raw.country_code, 8),
        user_id: safeId(raw.user_id),
        seller: { id: isRecord(raw.seller) ? safeId(raw.seller.id) : "" },
        category: safeText(raw.category, 100), city: safeText(raw.city, 100),
        price: safeNum(raw.price, 0, 999999999999) ?? "",
        title: safeText(raw.title, 300), currency: safeText(raw.currency, 12) };
}
function normVote(raw) {
    if (!isRecord(raw)) return null;
    return { available: raw.available === true,
        fair_pct: safeNum(raw.fair_pct, 0, 100),
        expensive_pct: safeNum(raw.expensive_pct, 0, 100),
        distinct_voters: safeInt(raw.distinct_voters, 0, 1000000000),
        my_vote: ["fair", "expensive"].includes(raw.my_vote)
            ? raw.my_vote : null };
}
function normRule(raw) {
    if (!isRecord(raw)) return null;
    return { enabled: raw.enabled === true,
        floor_price: safeNum(raw.floor_price, 0, 999999999999),
        max_discount_pct: safeNum(raw.max_discount_pct, 0, 100) };
}
function normHeat(raw) {
    if (!isRecord(raw)) return null;
    return { available: raw.available === true,
        level: ["very_hot", "hot", "warm", "cold"].includes(raw.level)
            ? raw.level : "cold",
        heat_index: safeNum(raw.heat_index, 0, 100),
        sample_band: safeText(raw.sample_band, 50),
        active_supply: safeInt(raw.active_supply, 0, 1000000000) };
}
function normHeatTop(data) {
    const seen = new Set(); const out = [];
    for (const r of rowsOf(data)) {
        if (!isRecord(r)) continue;
        const category = safeText(r.category, 100);
        if (!category || seen.has(category)) continue;
        seen.add(category);
        out.push({ category, heat_index: safeNum(r.heat_index, 0, 100) });
        if (out.length >= 20) break;
    }
    return out;
}
function normReceipts(data) {
    const seen = new Set(); const out = [];
    for (const r of rowsOf(data)) {
        if (!isRecord(r)) continue;
        const id = safeId(r.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, listing_id: safeId(r.listing_id),
            final_price: safeNum(r.final_price, 0, 999999999999),
            currency_code: safeText(r.currency_code, 12),
            condition: safeText(r.condition, 32),
            status: safeText(r.status, 32),
            my_confirmed: r.my_confirmed === true,
            initiator_id: safeId(r.initiator_id) });
        if (out.length >= 50) break;
    }
    return out;
}
function normIssued(raw) {
    if (!isRecord(raw)) return null;
    const qr = typeof raw.qr_payload === "string"
        ? raw.qr_payload.slice(0, 2048) : "";
    return qr ? { qr_payload: qr, code: safeText(raw.code, 64) } : null;
}
function normTemplateItems(data) {
    const seen = new Set(); const out = [];
    for (const r of rowsOf(isRecord(data) ? { items: data.items } : data)) {
        if (!isRecord(r)) continue;
        const key = safeId(r.key);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push({ key, label_ar: safeText(r.label_ar, 200) });
        if (out.length >= 100) break;
    }
    return out;
}
function normAnswers(raw) {
    const out = {};
    if (!isRecord(raw)) return out;
    for (const [k, v] of Object.entries(raw).slice(0, 100)) {
        const key = safeId(k);
        if (key && ["pass", "fail", "na"].includes(v)) out[key] = v;
    }
    return out;
}
function normInspections(data) {
    const seen = new Set(); const out = [];
    for (const r of rowsOf(data)) {
        if (!isRecord(r)) continue;
        const id = safeId(r.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, listing_id: safeId(r.listing_id),
            status: safeText(r.status, 40),
            version: safeInt(r.version, 0, 1000000),
            content_hash: safeText(r.content_hash, 256),
            signed_count: Array.isArray(r.signed_by)
                ? Math.min(r.signed_by.length, 2) : 0,
            my_signed: r.my_signed === true,
            creator_id: safeId(r.creator_id),
            answers: normAnswers(r.answers),
            notes: safeText(r.notes, 500) });
        if (out.length >= 50) break;
    }
    return out;
}
const validPrice = (v) => {
    const n = typeof v === "string" && v.trim() ? Number(v) : NaN;
    return Number.isFinite(n) && n > 0 && n <= 999999999999;
};
const validPct = (v) => {
    const n = typeof v === "string" && v.trim() ? Number(v) : NaN;
    return Number.isFinite(n) && n > 0 && n <= 100;
};
function errText(e) {
    let msg = "";
    try { msg = formatApiError(isRecord(e) ? e.response?.data?.detail : null); }
    catch (_) { msg = ""; }
    return typeof msg === "string" && msg.trim()
        ? msg.trim().slice(0, 500) : tr("تعذر تنفيذ الإجراء");
}

function fail(e) {
    toast.error(errText(e));
}

export const CONDITION_LABELS = {
    new: "جديد", // i18n-data: tr() key
    like_new: "كالجديد", // i18n-data: tr() key
    excellent: "ممتازة", // i18n-data: tr() key
    good: "جيدة", // i18n-data: tr() key
    fair: "مقبولة", // i18n-data: tr() key
    for_parts: "للقطع أو الصيانة", // i18n-data: tr() key
};

export function PriceVotePanel(props) {
    const listing = normListing(props?.listing);
    const user = normUser(props?.user);
    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const loadSeq = useRef(0);
    const load = useCallback(() => {
        const seq = ++loadSeq.current;
        setData(null);
        if (!listing.id) return;
        const req = user?.id
            ? api.get(`/listings/${encodeURIComponent(listing.id)}/price-vote/mine`)
            : api.get(`/listings/${encodeURIComponent(listing.id)}/price-vote`, {
                params: listing.country_code
                    ? { country_code: listing.country_code } : {},
            });
        req.then(({ data: d }) => {
                if (loadSeq.current === seq) setData(normVote(d));
            })
            .catch(() => {
                if (loadSeq.current === seq) setData(null);
            });
    }, [listing.id, listing.country_code, user?.id]);
    useEffect(() => { load(); }, [load]);
    const vote = async (value) => {
        if (busyRef.current || !listing.id
            || !["fair", "expensive"].includes(value)) return;
        busyRef.current = true;
        setBusy(true);
        try {
            const { data: d } = data?.my_vote === value
                ? await api.delete(
                    `/listings/${encodeURIComponent(listing.id)}/price-vote`)
                : await api.post(
                    `/listings/${encodeURIComponent(listing.id)}/price-vote`,
                    { vote: value });
            setData(normVote(d));
            toast.success(tr("تم حفظ تصويتك على السعر"));
        } catch (e) { fail(e); } finally { busyRef.current = false; setBusy(false); }
    };
    const isOwner = user
        && (listing.user_id || listing.seller?.id) === user.id;
    return (
        <section data-testid="price-vote-panel" className={card}>
            <h3 className={titleCls}>
                <Scale className="w-4 h-4 text-[var(--primary-text)]" />
                {tr("رأي المجتمع في السعر")}
            </h3>
            {data?.available ? (
                <p className="text-sm font-arabic-body text-[var(--text)]">
                    {tr("عادل")}: {data.fair_pct}% · {tr("غالٍ")}:{" "}
                    {data.expensive_pct}% ({data.distinct_voters}{" "}
                    {tr("مصوّت")})
                </p>
            ) : (
                <p className={muted}>
                    {tr("لا أصوات كافية بعد لعرض نسبة موثوقة")}
                </p>
            )}
            {user && !isOwner && (
                <div className="flex flex-wrap gap-1.5">
                    <button type="button" disabled={busy}
                        data-testid="price-vote-fair"
                        className={data?.my_vote === "fair"
                            ? primaryBtn : ghostBtn}
                        onClick={() => vote("fair")}>
                        {tr("السعر عادل")}
                    </button>
                    <button type="button" disabled={busy}
                        data-testid="price-vote-expensive"
                        className={data?.my_vote === "expensive"
                            ? primaryBtn : ghostBtn}
                        onClick={() => vote("expensive")}>
                        {tr("السعر غالٍ")}
                    </button>
                </div>
            )}
            <p className={muted}>
                {tr("صوت واحد لكل مستخدم، ويُرجَّح بسجل الجدية، ولا تظهر النسبة إلا بعد حد أدنى من المصوّتين")}
            </p>
        </section>
    );
}

export function HagglePanel(props) {
    const listing = normListing(props?.listing);
    const user = normUser(props?.user);
    const [rule, setRule] = useState(null);
    const [form, setForm] = useState({
        mode: "pct", value: "", auto_counter: true,
    });
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const loadSeq = useRef(0);
    const isOwner = user
        && (listing.user_id || listing.seller?.id) === user.id;
    const load = useCallback(() => {
        const seq = ++loadSeq.current;
        setRule(null);
        if (!user?.id || !listing.id) return;
        api.get(`/listings/${encodeURIComponent(listing.id)}/haggle-rule`)
            .then(({ data }) => {
                if (loadSeq.current === seq) setRule(normRule(data));
            })
            .catch(() => {
                if (loadSeq.current === seq) setRule(null);
            });
    }, [listing.id, user?.id]);
    useEffect(() => { load(); }, [load]);
    if (!user) return null;
    const save = async () => {
        if (busyRef.current || !listing.id) return;
        const mode = form.mode === "floor" ? "floor" : "pct";
        if (mode === "pct" ? !validPct(form.value)
            : !validPrice(form.value)) { fail(null); return; }
        busyRef.current = true;
        setBusy(true);
        try {
            const body = mode === "pct"
                ? { max_discount_pct: Number(form.value),
                    auto_counter: form.auto_counter === true }
                : { floor_price: Number(form.value),
                    auto_counter: form.auto_counter === true };
            const { data } = await api.put(
                `/listings/${encodeURIComponent(listing.id)}/haggle-rule`, body);
            setRule(normRule(data));
            toast.success(tr("تم تفعيل التفاوض المنظم"));
        } catch (e) { fail(e); } finally { busyRef.current = false; setBusy(false); }
    };
    const remove = async () => {
        if (busyRef.current || !listing.id) return;
        busyRef.current = true;
        setBusy(true);
        try {
            const { data } = await api.delete(
                `/listings/${encodeURIComponent(listing.id)}/haggle-rule`);
            setRule(normRule(data));
            toast.success(tr("تم إلغاء التفاوض المنظم"));
        } catch (e) { fail(e); } finally { busyRef.current = false; setBusy(false); }
    };
    return (
        <section data-testid="haggle-panel" className={card}>
            <h3 className={titleCls}>
                <Handshake className="w-4 h-4 text-[var(--primary-text)]" />
                {tr("التفاوض المنظم")}
            </h3>
            {!isOwner && (
                <p className={muted}>
                    {rule?.enabled
                        ? tr("هذا البائع يستخدم التفاوض المنظم: العروض الأقل مما يقبله تُقابل بعرض مضاد تلقائي أو اعتذار مهذب")
                        : tr("قدّم عرضك من زر العروض في الإعلان")}
                </p>
            )}
            {isOwner && (
                <>
                    <p className={muted}>
                        {tr("حدّد أقصى خصم أو حدًا أدنى سريًا؛ العروض الأقل منه تُقابل تلقائيًا بعرض مضاد أو اعتذار، دون إظهار حدك للمشترين")}
                    </p>
                    {rule?.enabled && (
                        <p className="text-sm font-arabic-body text-[var(--text)]">
                            {tr("الحد الأدنى السري")}: {rule.floor_price}
                            {" · "}{tr("أقصى خصم")}:{" "}
                            {rule.max_discount_pct}%
                        </p>
                    )}
                    <div className="grid grid-cols-2 gap-2">
                        <label className={muted}>
                            {tr("نوع الحد")}
                            <select className={field} value={form.mode}
                                onChange={(e) => setForm({
                                    ...form, mode: e.target.value })}>
                                <option value="pct">
                                    {tr("أقصى خصم %")}
                                </option>
                                <option value="floor">
                                    {tr("حد أدنى للسعر")}
                                </option>
                            </select>
                        </label>
                        <label className={muted}>
                            {tr("القيمة")}
                            <input type="number" inputMode="numeric" min="0" maxLength={32}
                                className={field}
                                value={form.value}
                                onChange={(e) => setForm({
                                    ...form, value: clip(e.target.value, 32) })} />
                        </label>
                    </div>
                    <label className="flex min-h-[48px] items-center gap-2 text-sm font-arabic-body text-[var(--text)]">
                        <input type="checkbox"
                            checked={form.auto_counter}
                            onChange={(e) => setForm({
                                ...form,
                                auto_counter: e.target.checked })} />
                        {tr("عرض مضاد تلقائي بدل الاعتذار")}
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                        <button type="button" disabled={busy}
                            data-testid="haggle-save"
                            className={primaryBtn} onClick={save}>
                            {tr("تفعيل التفاوض المنظم")}
                        </button>
                        {rule?.enabled && (
                            <button type="button" disabled={busy}
                                className={dangerBtn} onClick={remove}>
                                {tr("إلغاء التفاوض المنظم")}
                            </button>
                        )}
                    </div>
                </>
            )}
        </section>
    );
}

export function HeatPanel(props) {
    const listing = normListing(props?.listing);
    const [data, setData] = useState(null);
    useEffect(() => {
        setData(null);
        if (!listing.category || !listing.city) return undefined;
        let cancelled = false;
        api.get("/market/heat", {
            params: {
                category: listing.category, city: listing.city,
                ...(listing.country_code
                    ? { country_code: listing.country_code } : {}),
            },
        }).then(({ data: d }) => {
                if (!cancelled) setData(normHeat(d));
            })
            .catch(() => { if (!cancelled) setData(null); });
        return () => { cancelled = true; };
    }, [listing.category, listing.city, listing.country_code]);
    if (!data) return null;
    const levels = {
        very_hot: "طلب مرتفع جدًا", // i18n-data: tr() key
        hot: "طلب مرتفع", // i18n-data: tr() key
        warm: "طلب متوسط", // i18n-data: tr() key
        cold: "طلب منخفض", // i18n-data: tr() key
    };
    return (
        <section data-testid="heat-panel" className={card}>
            <h3 className={titleCls}>
                <Flame className="w-4 h-4 text-[var(--primary-text)]" />
                {tr("حرارة الطلب في الحي")}
            </h3>
            {data.available ? (
                <p className="text-sm font-arabic-body text-[var(--text)]">
                    {tr(levels[data.level])} ·{" "}
                    {data.heat_index}/100 · {tr("عينة")}{" "}
                    {data.sample_band} · {tr("إعلانات نشطة")}:{" "}
                    {data.active_supply}
                </p>
            ) : (
                <p className={muted}>
                    {tr("لا بيانات طلب كافية في هذه المدينة والفئة بعد")}
                </p>
            )}
            <p className={muted}>
                {tr("من البحوث المحفوظة وطلبات الشراء في آخر 30 يومًا، ولا يُعرض إلا بعد حد أدنى من المستخدمين")}
            </p>
        </section>
    );
}

export function HeatTopPanel(props) {
    const city = safeText(props?.city, 100);
    const countryCode = safeText(props?.countryCode, 8);
    const [items, setItems] = useState(null);
    useEffect(() => {
        setItems(null);
        if (!city) return undefined;
        let cancelled = false;
        api.get("/market/heat/top", {
            params: { city,
                ...(countryCode ? { country_code: countryCode } : {}) },
        }).then(({ data }) => {
                if (!cancelled) setItems(normHeatTop(data));
            })
            .catch(() => { if (!cancelled) setItems([]); });
        return () => { cancelled = true; };
    }, [city, countryCode]);
    if (!items?.length) return null;
    return (
        <section data-testid="heat-top-panel" className={card}>
            <h3 className={titleCls}>
                <Flame className="w-4 h-4 text-[var(--primary-text)]" />
                {tr("الأكثر طلبًا في مدينتك")}
            </h3>
            <ul className="space-y-1 text-sm font-arabic-body text-[var(--text)]">
                {items.map((item) => (
                    <li key={item.category}>
                        {item.category} · {item.heat_index}/100
                    </li>
                ))}
            </ul>
        </section>
    );
}

export function DealReceiptPanel(props) {
    const listing = normListing(props?.listing);
    const user = normUser(props?.user);
    const [items, setItems] = useState([]);
    const [issued, setIssued] = useState(null);
    const [form, setForm] = useState({
        counterparty_id: "", final_price: listing?.price || "",
        condition: "good", consent_public: false,
    });
    const [confirm, setConfirm] = useState({});
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const loadSeq = useRef(0);
    const load = useCallback(() => {
        const seq = ++loadSeq.current;
        api.get("/deal-receipts/mine")
            .then(({ data }) => {
                if (loadSeq.current === seq) setItems(normReceipts(data));
            })
            .catch(() => {
                if (loadSeq.current === seq) setItems([]);
            });
    }, []);
    useEffect(() => { load(); }, [load]);
    const issue = async () => {
        if (busyRef.current || !listing.id) return;
        const counterpartyId = safeId(form.counterparty_id);
        if (!counterpartyId || !validPrice(String(form.final_price))) {
            fail(null); return;
        }
        busyRef.current = true;
        setBusy(true);
        try {
            const { data } = await api.post(
                `/listings/${encodeURIComponent(listing.id)}/deal-receipt`, {
                    counterparty_id: counterpartyId,
                    final_price: Number(form.final_price),
                    condition: Object.hasOwn(CONDITION_LABELS, form.condition)
                        ? form.condition : "good",
                    consent_public: form.consent_public === true,
                });
            setIssued(normIssued(data));
            toast.success(tr("تم إنشاء إيصال الصفقة"));
            load();
        } catch (e) { fail(e); } finally { busyRef.current = false; setBusy(false); }
    };
    const act = async (item, kind) => {
        if (busyRef.current || !isRecord(item) || !safeId(item.id)
            || !["confirm", "cancel"].includes(kind)) return;
        busyRef.current = true;
        setBusy(true);
        try {
            if (kind === "cancel") {
                await api.post(
                    `/deal-receipts/${encodeURIComponent(item.id)}/cancel`, {});
            } else {
                const c = isRecord(confirm[item.id]) ? confirm[item.id] : {};
                const price = c.final_price ?? item.final_price;
                if (!validPrice(String(price))) { fail(null); return; }
                await api.post(
                    `/deal-receipts/${encodeURIComponent(item.id)}/confirm`, {
                    code: clip(c.code, 64).trim() || undefined,
                    final_price: Number(price),
                    condition: Object.hasOwn(CONDITION_LABELS, c.condition)
                        ? c.condition
                        : Object.hasOwn(CONDITION_LABELS, item.condition)
                            ? item.condition : "good",
                    consent_public: c.consent_public === true,
                });
            }
            toast.success(tr("تم تحديث إيصال الصفقة"));
            load();
        } catch (e) { fail(e); } finally { busyRef.current = false; setBusy(false); }
    };
    const mine = items.filter(
        (i) => i.listing_id === listing.id);
    return (
        <section data-testid="deal-receipt-panel" className={card}>
            <h3 className={titleCls}>
                <QrCode className="w-4 h-4 text-[var(--primary-text)]" />
                {tr("إيصال صفقة برمز QR")}
            </h3>
            <p className={muted}>
                {tr("عند المقابلة: أنشئ الإيصال وأظهر رمز QR للطرف الآخر، ويؤكد الطرفان نفس السعر والحالة. الدفع خارج المنصة دائمًا")}
            </p>
            <div className="grid grid-cols-2 gap-2">
                <label className={muted}>
                    {tr("معرّف الطرف الآخر")}
                    <input className={field} maxLength={128}
                        value={form.counterparty_id}
                        onChange={(e) => setForm({
                            ...form,
                            counterparty_id: clip(e.target.value, 128) })} />
                </label>
                <label className={muted}>
                    {tr("السعر النهائي المتفق عليه")}
                    <input type="number" inputMode="numeric" min="0" maxLength={32}
                        className={field}
                        value={form.final_price}
                        onChange={(e) => setForm({
                            ...form, final_price: clip(e.target.value, 32) })} />
                </label>
                <label className={muted}>
                    {tr("حالة السلعة")}
                    <select className={field} value={form.condition}
                        onChange={(e) => setForm({
                            ...form, condition: e.target.value })}>
                        {Object.entries(CONDITION_LABELS).map(
                            ([k, label]) => (
                                <option key={k} value={k}>
                                    {tr(label)}
                                </option>))}
                    </select>
                </label>
                <label className="flex min-h-[48px] items-center gap-2 text-sm font-arabic-body text-[var(--text)]">
                    <input type="checkbox"
                        checked={form.consent_public}
                        onChange={(e) => setForm({
                            ...form,
                            consent_public: e.target.checked })} />
                    {tr("أوافق على عرض سعر البيع المؤكد")}
                </label>
            </div>
            <button type="button" disabled={busy}
                data-testid="deal-receipt-issue"
                className={primaryBtn} onClick={issue}>
                {tr("إنشاء إيصال الصفقة")}
            </button>
            {issued?.qr_payload && (
                <div className="flex items-center gap-3">
                    <QRCodeSVG value={issued.qr_payload} size={112} />
                    <p className="text-sm font-arabic-body text-[var(--text)]">
                        {tr("رمز الإيصال")}:{" "}
                        <span dir="ltr" className="font-black">
                            {issued.code}
                        </span>
                        <span className={`block ${muted}`}>
                            {tr("يظهر مرة واحدة — أظهره للطرف الآخر عند المقابلة فقط")}
                        </span>
                    </p>
                </div>
            )}
            <ul className="space-y-2">
                {mine.map((item) => (
                    <li key={item.id}
                        className="rounded-xl border border-[var(--border)] p-3 space-y-2">
                        <p className="text-sm font-arabic-body text-[var(--text)]">
                            {item.final_price} {item.currency_code}
                            {" · "}{tr(CONDITION_LABELS[item.condition]
                                || item.condition)}
                            {" · "}{item.status}
                        </p>
                        {item.status === "pending"
                            && !item.my_confirmed && (
                            <div className="flex flex-wrap gap-1.5">
                                {item.initiator_id !== user?.id && (
                                    <input className={`${field} max-w-40`}
                                        maxLength={64}
                                        placeholder={tr("رمز الإيصال")}
                                        aria-label={tr("رمز الإيصال")}
                                        onChange={(e) => setConfirm({
                                            ...confirm,
                                            [item.id]: {
                                                ...(isRecord(confirm[item.id])
                                                    ? confirm[item.id] : {}),
                                                code: clip(e.target.value, 64),
                                            } })} />
                                )}
                                <button type="button" disabled={busy}
                                    className={primaryBtn}
                                    onClick={() => act(item, "confirm")}>
                                    {tr("أؤكد السعر والحالة")}
                                </button>
                                <button type="button" disabled={busy}
                                    className={dangerBtn}
                                    onClick={() => act(item, "cancel")}>
                                    {tr("إلغاء الإيصال")}
                                </button>
                            </div>
                        )}
                    </li>
                ))}
            </ul>
        </section>
    );
}

export function InspectionPanel(props) {
    const listing = normListing(props?.listing);
    const user = normUser(props?.user);
    const [template, setTemplate] = useState(null);
    const [items, setItems] = useState([]);
    const [answers, setAnswers] = useState({});
    const [counterparty, setCounterparty] = useState("");
    const [notes, setNotes] = useState("");
    const [editing, setEditing] = useState(null);
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const loadSeq = useRef(0);
    const load = useCallback(() => {
        const seq = ++loadSeq.current;
        setTemplate(null); setItems([]); setEditing(null);
        if (!listing.id) return;
        api.get(`/listings/${encodeURIComponent(listing.id)}/inspection-template`)
            .then(({ data }) => {
                if (loadSeq.current !== seq) return;
                const tplItems = normTemplateItems(data);
                setTemplate({ items: tplItems });
                setAnswers(Object.fromEntries(
                    tplItems.map((i) => [i.key, "pass"])));
            }).catch(() => {
                if (loadSeq.current === seq) setTemplate(null);
            });
        api.get("/inspections/mine")
            .then(({ data }) => {
                if (loadSeq.current === seq) setItems(normInspections(data));
            })
            .catch(() => {
                if (loadSeq.current === seq) setItems([]);
            });
    }, [listing.id]);
    useEffect(() => { load(); }, [load]);
    const submit = async () => {
        if (busyRef.current || !listing.id) return;
        const counterpartyId = safeId(counterparty);
        if (!editing && !counterpartyId) { fail(null); return; }
        busyRef.current = true;
        setBusy(true);
        try {
            if (editing) {
                await api.put(
                    `/inspections/${encodeURIComponent(editing)}`, {
                    answers: normAnswers(answers), notes: clip(notes, 500),
                });
                setEditing(null);
            } else {
                await api.post(
                    `/listings/${encodeURIComponent(listing.id)}/inspections`, {
                    counterparty_id: counterpartyId,
                    answers: normAnswers(answers), notes: clip(notes, 500),
                });
            }
            toast.success(tr("تم حفظ قائمة الفحص وتوقيعها"));
            load();
        } catch (e) { fail(e); } finally { busyRef.current = false; setBusy(false); }
    };
    const respond = async (item, action) => {
        if (busyRef.current || !isRecord(item) || !safeId(item.id)
            || !["sign", "reject", "cancel"].includes(action)) return;
        busyRef.current = true;
        setBusy(true);
        try {
            await api.post(
                `/inspections/${encodeURIComponent(item.id)}/respond`, {
                action, version: safeInt(item.version, 0, 1000000),
                content_hash: safeText(item.content_hash, 256),
            });
            toast.success(tr("تم تحديث قائمة الفحص"));
            load();
        } catch (e) { fail(e); } finally { busyRef.current = false; setBusy(false); }
    };
    const mine = items.filter((i) => i.listing_id === listing.id);
    const answerLabels = {
        pass: "سليم", // i18n-data: tr() key
        fail: "فيه عيب", // i18n-data: tr() key
        na: "لا ينطبق", // i18n-data: tr() key
    };
    return (
        <section data-testid="inspection-panel" className={card}>
            <h3 className={titleCls}>
                <ClipboardCheck
                    className="w-4 h-4 text-[var(--primary-text)]" />
                {tr("قائمة فحص مشتركة موقّعة")}
            </h3>
            <p className={muted}>
                {tr("افحصا معًا عند المقابلة ووقّعا نفس النسخة؛ أي تعديل يلغي توقيع الطرف الآخر حتى يراجع من جديد")}
            </p>
            {!editing && (
                <label className={muted}>
                    {tr("معرّف الطرف الآخر")}
                    <input className={field} value={counterparty}
                        maxLength={128}
                        onChange={(e) => setCounterparty(
                            clip(e.target.value, 128))} />
                </label>
            )}
            <ul className="space-y-1.5">
                {(template?.items || []).map((item) => (
                    <li key={item.key}
                        className="flex min-h-[48px] items-center gap-2 text-sm font-arabic-body text-[var(--text)]">
                        <span className="flex-1">{tr(item.label_ar)}</span>
                        <select className={`${field} max-w-32`}
                            aria-label={tr(item.label_ar)}
                            value={answers[item.key] || "pass"}
                            onChange={(e) => setAnswers({
                                ...answers,
                                [item.key]: e.target.value })}>
                            {Object.entries(answerLabels).map(
                                ([k, label]) => (
                                    <option key={k} value={k}>
                                        {tr(label)}
                                    </option>))}
                        </select>
                    </li>
                ))}
            </ul>
            <label className={muted}>
                {tr("ملاحظات الفحص")}
                <input className={field} value={notes} maxLength={500}
                    onChange={(e) => setNotes(clip(e.target.value, 500))} />
            </label>
            <button type="button" disabled={busy}
                data-testid="inspection-submit"
                className={primaryBtn} onClick={submit}>
                {editing ? tr("حفظ التعديل والتوقيع")
                    : tr("إنشاء القائمة وتوقيعها")}
            </button>
            <ul className="space-y-2">
                {mine.map((item) => (
                    <li key={item.id}
                        className="rounded-xl border border-[var(--border)] p-3 space-y-2">
                        <p className="text-sm font-arabic-body text-[var(--text)]">
                            {item.status} · {tr("النسخة")}{" "}
                            {item.version} · {tr("وقّع")}:{" "}
                            {item.signed_count}/2
                        </p>
                        {item.status === "pending_signatures" && (
                            <div className="flex flex-wrap gap-1.5">
                                {!item.my_signed && (
                                    <>
                                        <button type="button"
                                            disabled={busy}
                                            className={primaryBtn}
                                            onClick={() => respond(
                                                item, "sign")}>
                                            {tr("أوقّع هذه النسخة")}
                                        </button>
                                        <button type="button"
                                            disabled={busy}
                                            className={dangerBtn}
                                            onClick={() => respond(
                                                item, "reject")}>
                                            {tr("رفض القائمة")}
                                        </button>
                                    </>
                                )}
                                <button type="button" disabled={busy}
                                    className={ghostBtn}
                                    onClick={() => {
                                        setEditing(item.id);
                                        setAnswers(normAnswers(item.answers));
                                        setNotes(safeText(item.notes, 500));
                                    }}>
                                    {tr("تعديل القائمة")}
                                </button>
                                {item.creator_id === user?.id && (
                                    <button type="button" disabled={busy}
                                        className={dangerBtn}
                                        onClick={() => respond(
                                            item, "cancel")}>
                                        {tr("إلغاء القائمة")}
                                    </button>
                                )}
                            </div>
                        )}
                    </li>
                ))}
            </ul>
        </section>
    );
}

export function Novel2Hub(props) {
    const user = normUser(props?.user);
    const countryCode = safeText(props?.countryCode, 8);
    const initialListingId = safeId(props?.initialListingId);
    const [listingId, setListingId] = useState(
        initialListingId || "");
    const [listing, setListing] = useState(null);
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const loadSeq = useRef(0);
    const load = useCallback(async (rawId) => {
        const id = safeId(rawId);
        if (!id) return;
        const seq = ++loadSeq.current;
        setBusy(true);
        try {
            const { data } = await api.get(
                `/listings/${encodeURIComponent(id)}`, {
                params: countryCode ? { country_code: countryCode } : {},
            });
            if (loadSeq.current !== seq) return;
            const norm = normListing(data);
            setListing(norm.id ? norm : null);
        } catch (e) {
            if (loadSeq.current === seq) { fail(e); setListing(null); }
        } finally {
            if (loadSeq.current === seq) setBusy(false);
        }
    }, [countryCode]);
    useEffect(() => {
        if (initialListingId) load(initialListingId);
    }, [initialListingId, load]);
    return (
        <div className="space-y-4" data-testid="novel2-hub">
            <section className={card}>
                <h3 className={titleCls}>
                    <Handshake
                        className="w-4 h-4 text-[var(--primary-text)]" />
                    {tr("أدوات الصفقة الآمنة")}
                </h3>
                <p className={muted}>
                    {tr("أدخل معرّف الإعلان لاستخدام إيصال QR وقائمة الفحص وتصويت السعر وحرارة الطلب والتفاوض المنظم")}
                </p>
                <MyListingPicker value={listingId} countryCode={countryCode}
                    onChange={(id) => {
                        const safe = safeId(id);
                        setListingId(safe); if (safe) load(safe);
                    }} />
                <div className="flex gap-2">
                    <input className={field} value={listingId}
                        maxLength={128}
                        aria-label={tr("معرّف الإعلان")}
                        placeholder={tr("معرّف الإعلان")}
                        onChange={(e) => setListingId(
                            clip(e.target.value, 128))} />
                    <button type="button" disabled={busy}
                        className={primaryBtn}
                        onClick={() => load(listingId.trim())}>
                        {tr("فتح أدوات الإعلان")}
                    </button>
                </div>
                {listing && (
                    <p className="text-sm font-arabic-body text-[var(--text)]">
                        {listing.title} · {listing.price}{" "}
                        {listing.currency || ""}
                    </p>
                )}
            </section>
            {listing && (
                <>
                    <PriceVotePanel listing={listing} user={user} />
                    <HeatPanel listing={listing} />
                    <HagglePanel listing={listing} user={user} />
                    <DealReceiptPanel listing={listing} user={user} />
                    <InspectionPanel listing={listing} user={user} />
                </>
            )}
            <HeatTopPanel city={listing?.city}
                countryCode={countryCode} />
        </div>
    );
}
