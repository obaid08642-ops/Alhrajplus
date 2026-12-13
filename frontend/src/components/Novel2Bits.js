import { useCallback, useEffect, useState } from "react";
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

const btn = "px-3 py-1.5 rounded-full text-xs font-arabic font-bold border transition-colors disabled:opacity-50 min-h-11";
const primaryBtn = `${btn} bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]`;
const ghostBtn = `${btn} bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]`;
const dangerBtn = `${btn} bg-red-500/10 text-red-600 border-red-500/40`;
const field = "px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] text-sm font-arabic-body text-[var(--text)] w-full";
const card = "bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 space-y-3";
const titleCls = "font-arabic font-bold text-[var(--text)] flex items-center gap-1.5";
const muted = "text-xs font-arabic-body text-[var(--text-muted)]";

function fail(e) {
    toast.error(formatApiError(e.response?.data?.detail)
        || tr("تعذر تنفيذ الإجراء"));
}

export const CONDITION_LABELS = {
    new: "جديد", // i18n-data: tr() key
    like_new: "كالجديد", // i18n-data: tr() key
    excellent: "ممتازة", // i18n-data: tr() key
    good: "جيدة", // i18n-data: tr() key
    fair: "مقبولة", // i18n-data: tr() key
    for_parts: "للقطع أو الصيانة", // i18n-data: tr() key
};

export function PriceVotePanel({ listing, user }) {
    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(false);
    const load = useCallback(() => {
        const req = user
            ? api.get(`/listings/${listing.id}/price-vote/mine`)
            : api.get(`/listings/${listing.id}/price-vote`, {
                params: { country_code: listing.country_code },
            });
        req.then(({ data: d }) => setData(d))
            .catch(() => setData(null));
    }, [listing.id, listing.country_code, user]);
    useEffect(() => { load(); }, [load]);
    const vote = async (value) => {
        setBusy(true);
        try {
            const { data: d } = data?.my_vote === value
                ? await api.delete(
                    `/listings/${listing.id}/price-vote`)
                : await api.post(
                    `/listings/${listing.id}/price-vote`,
                    { vote: value });
            setData(d);
            toast.success(tr("تم حفظ تصويتك على السعر"));
        } catch (e) { fail(e); } finally { setBusy(false); }
    };
    const isOwner = user
        && (listing.user_id || listing.seller?.id) === user.id;
    return (
        <section data-testid="price-vote-panel" className={card}>
            <h3 className={titleCls}>
                <Scale className="w-4 h-4 text-[var(--primary)]" />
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

export function HagglePanel({ listing, user }) {
    const [rule, setRule] = useState(null);
    const [form, setForm] = useState({
        mode: "pct", value: "", auto_counter: true,
    });
    const [busy, setBusy] = useState(false);
    const isOwner = user
        && (listing.user_id || listing.seller?.id) === user.id;
    const load = useCallback(() => {
        if (!user) return;
        api.get(`/listings/${listing.id}/haggle-rule`)
            .then(({ data }) => setRule(data))
            .catch(() => setRule(null));
    }, [listing.id, user]);
    useEffect(() => { load(); }, [load]);
    if (!user) return null;
    const save = async () => {
        setBusy(true);
        try {
            const body = form.mode === "pct"
                ? { max_discount_pct: Number(form.value),
                    auto_counter: form.auto_counter }
                : { floor_price: Number(form.value),
                    auto_counter: form.auto_counter };
            const { data } = await api.put(
                `/listings/${listing.id}/haggle-rule`, body);
            setRule(data);
            toast.success(tr("تم تفعيل التفاوض المنظم"));
        } catch (e) { fail(e); } finally { setBusy(false); }
    };
    const remove = async () => {
        setBusy(true);
        try {
            const { data } = await api.delete(
                `/listings/${listing.id}/haggle-rule`);
            setRule(data);
            toast.success(tr("تم إلغاء التفاوض المنظم"));
        } catch (e) { fail(e); } finally { setBusy(false); }
    };
    return (
        <section data-testid="haggle-panel" className={card}>
            <h3 className={titleCls}>
                <Handshake className="w-4 h-4 text-[var(--primary)]" />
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
                            <input type="number" min="0" className={field}
                                value={form.value}
                                onChange={(e) => setForm({
                                    ...form, value: e.target.value })} />
                        </label>
                    </div>
                    <label className="flex items-center gap-2 text-sm font-arabic-body text-[var(--text)]">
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

export function HeatPanel({ listing }) {
    const [data, setData] = useState(null);
    useEffect(() => {
        if (!listing?.category || !listing?.city) return;
        api.get("/market/heat", {
            params: {
                category: listing.category, city: listing.city,
                country_code: listing.country_code,
            },
        }).then(({ data: d }) => setData(d))
            .catch(() => setData(null));
    }, [listing?.category, listing?.city, listing?.country_code]);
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
                <Flame className="w-4 h-4 text-[var(--primary)]" />
                {tr("حرارة الطلب في الحي")}
            </h3>
            {data.available ? (
                <p className="text-sm font-arabic-body text-[var(--text)]">
                    {tr(levels[data.level] || data.level)} ·{" "}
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

export function HeatTopPanel({ city, countryCode }) {
    const [items, setItems] = useState(null);
    useEffect(() => {
        if (!city) return;
        api.get("/market/heat/top", {
            params: { city, country_code: countryCode },
        }).then(({ data }) => setItems(data?.items || []))
            .catch(() => setItems([]));
    }, [city, countryCode]);
    if (!items?.length) return null;
    return (
        <section data-testid="heat-top-panel" className={card}>
            <h3 className={titleCls}>
                <Flame className="w-4 h-4 text-[var(--primary)]" />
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

export function DealReceiptPanel({ listing, user }) {
    const [items, setItems] = useState([]);
    const [issued, setIssued] = useState(null);
    const [form, setForm] = useState({
        counterparty_id: "", final_price: listing?.price || "",
        condition: "good", consent_public: false,
    });
    const [confirm, setConfirm] = useState({});
    const [busy, setBusy] = useState(false);
    const load = useCallback(() => {
        api.get("/deal-receipts/mine")
            .then(({ data }) => setItems(data?.items || []))
            .catch(() => setItems([]));
    }, []);
    useEffect(() => { load(); }, [load]);
    const issue = async () => {
        setBusy(true);
        try {
            const { data } = await api.post(
                `/listings/${listing.id}/deal-receipt`, {
                    counterparty_id: form.counterparty_id.trim(),
                    final_price: Number(form.final_price),
                    condition: form.condition,
                    consent_public: form.consent_public,
                });
            setIssued(data);
            toast.success(tr("تم إنشاء إيصال الصفقة"));
            load();
        } catch (e) { fail(e); } finally { setBusy(false); }
    };
    const act = async (item, kind) => {
        setBusy(true);
        try {
            if (kind === "cancel") {
                await api.post(`/deal-receipts/${item.id}/cancel`, {});
            } else {
                const c = confirm[item.id] || {};
                await api.post(`/deal-receipts/${item.id}/confirm`, {
                    code: c.code || undefined,
                    final_price: Number(
                        c.final_price ?? item.final_price),
                    condition: c.condition || item.condition,
                    consent_public: Boolean(c.consent_public),
                });
            }
            toast.success(tr("تم تحديث إيصال الصفقة"));
            load();
        } catch (e) { fail(e); } finally { setBusy(false); }
    };
    const mine = items.filter(
        (i) => i.listing_id === listing.id);
    return (
        <section data-testid="deal-receipt-panel" className={card}>
            <h3 className={titleCls}>
                <QrCode className="w-4 h-4 text-[var(--primary)]" />
                {tr("إيصال صفقة برمز QR")}
            </h3>
            <p className={muted}>
                {tr("عند المقابلة: أنشئ الإيصال وأظهر رمز QR للطرف الآخر، ويؤكد الطرفان نفس السعر والحالة. الدفع خارج المنصة دائمًا")}
            </p>
            <div className="grid grid-cols-2 gap-2">
                <label className={muted}>
                    {tr("معرّف الطرف الآخر")}
                    <input className={field}
                        value={form.counterparty_id}
                        onChange={(e) => setForm({
                            ...form,
                            counterparty_id: e.target.value })} />
                </label>
                <label className={muted}>
                    {tr("السعر النهائي المتفق عليه")}
                    <input type="number" min="0" className={field}
                        value={form.final_price}
                        onChange={(e) => setForm({
                            ...form, final_price: e.target.value })} />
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
                <label className="flex items-center gap-2 text-sm font-arabic-body text-[var(--text)]">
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
                                        placeholder={tr("رمز الإيصال")}
                                        aria-label={tr("رمز الإيصال")}
                                        onChange={(e) => setConfirm({
                                            ...confirm,
                                            [item.id]: {
                                                ...confirm[item.id],
                                                code: e.target.value,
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

export function InspectionPanel({ listing, user }) {
    const [template, setTemplate] = useState(null);
    const [items, setItems] = useState([]);
    const [answers, setAnswers] = useState({});
    const [counterparty, setCounterparty] = useState("");
    const [notes, setNotes] = useState("");
    const [editing, setEditing] = useState(null);
    const [busy, setBusy] = useState(false);
    const load = useCallback(() => {
        api.get(`/listings/${listing.id}/inspection-template`)
            .then(({ data }) => {
                setTemplate(data);
                setAnswers(Object.fromEntries(
                    (data.items || []).map((i) => [i.key, "pass"])));
            }).catch(() => setTemplate(null));
        api.get("/inspections/mine")
            .then(({ data }) => setItems(data?.items || []))
            .catch(() => setItems([]));
    }, [listing.id]);
    useEffect(() => { load(); }, [load]);
    const submit = async () => {
        setBusy(true);
        try {
            if (editing) {
                await api.put(`/inspections/${editing}`, {
                    answers, notes,
                });
                setEditing(null);
            } else {
                await api.post(`/listings/${listing.id}/inspections`, {
                    counterparty_id: counterparty.trim(),
                    answers, notes,
                });
            }
            toast.success(tr("تم حفظ قائمة الفحص وتوقيعها"));
            load();
        } catch (e) { fail(e); } finally { setBusy(false); }
    };
    const respond = async (item, action) => {
        setBusy(true);
        try {
            await api.post(`/inspections/${item.id}/respond`, {
                action, version: item.version,
                content_hash: item.content_hash,
            });
            toast.success(tr("تم تحديث قائمة الفحص"));
            load();
        } catch (e) { fail(e); } finally { setBusy(false); }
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
                    className="w-4 h-4 text-[var(--primary)]" />
                {tr("قائمة فحص مشتركة موقّعة")}
            </h3>
            <p className={muted}>
                {tr("افحصا معًا عند المقابلة ووقّعا نفس النسخة؛ أي تعديل يلغي توقيع الطرف الآخر حتى يراجع من جديد")}
            </p>
            {!editing && (
                <label className={muted}>
                    {tr("معرّف الطرف الآخر")}
                    <input className={field} value={counterparty}
                        onChange={(e) => setCounterparty(
                            e.target.value)} />
                </label>
            )}
            <ul className="space-y-1.5">
                {(template?.items || []).map((item) => (
                    <li key={item.key}
                        className="flex items-center gap-2 text-sm font-arabic-body text-[var(--text)]">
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
                    onChange={(e) => setNotes(e.target.value)} />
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
                            {item.signed_by.length}/2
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
                                        setAnswers(item.answers);
                                        setNotes(item.notes || "");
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

export function Novel2Hub({ user, countryCode, initialListingId }) {
    const [listingId, setListingId] = useState(
        initialListingId || "");
    const [listing, setListing] = useState(null);
    const [busy, setBusy] = useState(false);
    const load = useCallback(async (id) => {
        if (!id) return;
        setBusy(true);
        try {
            const { data } = await api.get(`/listings/${id}`, {
                params: { country_code: countryCode },
            });
            setListing(data);
        } catch (e) { fail(e); setListing(null); }
        finally { setBusy(false); }
    }, [countryCode]);
    useEffect(() => {
        if (initialListingId) load(initialListingId);
    }, [initialListingId, load]);
    return (
        <div className="space-y-4" data-testid="novel2-hub">
            <section className={card}>
                <h3 className={titleCls}>
                    <Handshake
                        className="w-4 h-4 text-[var(--primary)]" />
                    {tr("أدوات الصفقة الآمنة")}
                </h3>
                <p className={muted}>
                    {tr("أدخل معرّف الإعلان لاستخدام إيصال QR وقائمة الفحص وتصويت السعر وحرارة الطلب والتفاوض المنظم")}
                </p>
                <MyListingPicker value={listingId} countryCode={countryCode}
                    onChange={(id) => { setListingId(id); if (id) load(id); }} />
                <div className="flex gap-2">
                    <input className={field} value={listingId}
                        aria-label={tr("معرّف الإعلان")}
                        placeholder={tr("معرّف الإعلان")}
                        onChange={(e) => setListingId(
                            e.target.value)} />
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
