import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { TrendingDown, Target } from "lucide-react";
import { toast } from "sonner";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

// Novel features UI: smart price-drop schedule (listing detail)
// and wanted-ads matches (buy requests). All features are free.

const btn = "min-h-[48px] px-3 py-1.5 rounded-full text-xs font-arabic font-bold border transition-colors disabled:opacity-50";
const primaryBtn = `${btn} bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]`;
const ghostBtn = `${btn} bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]`;
const dangerBtn = `${btn} bg-[var(--danger)]/10 text-[var(--danger)] border-[var(--danger)]/40`;
const field = "min-h-[48px] px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] text-sm font-arabic-body text-[var(--text)] w-full";


// Malformed-payload guards: API rows/props may be null, objects,
// duplicated, or oversized; nothing below may crash render or leak
// into a request/link.
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeText = (v, max) => (typeof v === "string" ? v.trim().slice(0, max)
    : typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : "");
const safeId = (v) => safeText(v, 128);
const safeAmount = (v) => (typeof v === "number" && Number.isFinite(v)
    && v >= 0 && v <= 1000000000 ? v : null);
const safeInt = (v, min, max) => (typeof v === "number" && Number.isFinite(v)
    && v >= min && v <= max ? Math.round(v) : null);
const safeDate = (v) => {
    if (typeof v !== "string" && typeof v !== "number") return null;
    const d = new Date(v); const y = d.getFullYear();
    return Number.isFinite(d.getTime()) && y >= 2000 && y <= 2100 ? d : null;
};
const errText = (e, fallback) => {
    try {
        return safeText(typeof formatApiError === "function"
            ? formatApiError(e?.response?.data?.detail) : "", 300) || fallback;
    } catch (_) { return fallback; }
};
function normSchedule(raw) {
    if (!isRecord(raw)) return null;
    const pct = safeInt(raw.pct, 1, 100);
    const interval = safeInt(raw.interval_days, 1, 365);
    if (pct === null || interval === null) return null;
    return {
        pct, interval_days: interval,
        floor_price: safeAmount(raw.floor_price),
        status: safeText(raw.status, 32),
        next_drop_at: safeDate(raw.next_drop_at),
    };
}
function validDropForm(form) {
    if (!isRecord(form)) return null;
    const num = (v) => (typeof v === "string" && v.trim() !== ""
        ? Number(v) : typeof v === "number" ? v : NaN);
    const pct = safeInt(num(form.pct), 1, 30);
    const interval = safeInt(num(form.interval_days), 1, 30);
    const floor = safeAmount(num(form.floor_price));
    if (pct === null || interval === null || floor === null) return null;
    return { pct, interval_days: interval, floor_price: floor };
}
function normMatches(data) {
    const rows = Array.isArray(data) ? data
        : isRecord(data) && Array.isArray(data.items) ? data.items : [];
    const seen = new Set(); const out = [];
    for (const raw of rows) {
        if (!isRecord(raw)) continue;
        const listing = isRecord(raw.listing) ? raw.listing : {};
        const listingId = safeId(raw.listing_id) || safeId(listing.id);
        const id = safeId(raw.id) || listingId;
        const title = safeText(listing.title, 200)
            || safeText(raw.listing_title, 200);
        if (!id || !title || seen.has(id)) continue;
        seen.add(id);
        const images = Array.isArray(listing.images) ? listing.images : [];
        out.push({
            id, listingId, title,
            image: typeof images[0] === "string" ? images[0].slice(0, 2000) : "",
            city: safeText(listing.city, 100),
            price: safeAmount(listing.price),
            currency: /^[A-Za-z]{3}$/.test(safeText(listing.currency, 3))
                ? safeText(listing.currency, 3).toUpperCase() : "",
        });
        if (out.length >= 50) break;
    }
    return out;
}

function fail(e) {
    toast.error(errText(e, tr("تعذر تنفيذ الإجراء")));
}

export function PriceDropLabel({ listing }) {
    const raw = isRecord(listing) ? listing.auto_price_drop : null;
    if (!isRecord(raw) || raw.active !== true) return null;
    const label = normSchedule(raw);
    if (!label) return null;
    return (
        <p data-testid="price-drop-label"
            className="inline-flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--primary-text)] bg-[var(--primary)]/10 border border-[var(--primary)]/30 rounded-full px-2.5 py-1">
            <TrendingDown className="w-4 h-4" />
            {tr("السعر ينخفض تلقائيًا")} {label.pct}%{" "}
            {tr("كل")} {label.interval_days} {tr("يوم")}
            {label.next_drop_at && (
                <>{" · "}{tr("التخفيض القادم")}{" "}
                    {label.next_drop_at.toLocaleDateString()}</>
            )}
        </p>
    );
}

export function PriceDropPanel({ listing }) {
    const [schedule, setSchedule] = useState(null);
    const [form, setForm] = useState({ pct: 5, interval_days: 7, floor_price: "" });
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const seqRef = useRef(0);
    const listingId = safeId(isRecord(listing) ? listing.id : "");
    const eid = encodeURIComponent(listingId);
    const load = useCallback(() => {
        if (!listingId) { setSchedule(null); return; }
        const seq = ++seqRef.current;
        api.get(`/listings/${eid}/price-drop-schedule`)
            .then(({ data }) => {
                if (seq === seqRef.current) {
                    setSchedule(normSchedule(data?.schedule));
                }
            })
            .catch(() => {
                if (seq === seqRef.current) setSchedule(null);
            });
    }, [listingId, eid]);
    useEffect(() => {
        seqRef.current += 1; busyRef.current = false; setBusy(false);
        setSchedule(null);
        setForm({ pct: 5, interval_days: 7, floor_price: "" });
        load();
        return () => { seqRef.current += 1; };
    }, [load]);
    const run = async (fn, successKey) => {
        if (busyRef.current || typeof fn !== "function" || !listingId) return;
        busyRef.current = true; setBusy(true);
        try {
            await fn();
            toast.success(tr(safeText(successKey, 200))); load();
        } catch (e) { fail(e); }
        finally { busyRef.current = false; setBusy(false); }
    };
    if (!listingId) return null;
    return (
        <section data-testid="price-drop-panel"
            className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 space-y-3">
            <h3 className="font-arabic font-bold text-[var(--text)] flex items-center gap-1.5">
                <TrendingDown className="w-4 h-4 text-[var(--primary-text)]" />
                {tr("جدولة تخفيض السعر تلقائيًا")}
            </h3>
            <p className="text-xs font-arabic-body text-[var(--text-muted)]">
                {tr("اختر نسبة ومدة وحدًا أدنى للسعر؛ يُخفَّض السعر تلقائيًا ويُبلَّغ المهتمون، وتتوقف الجدولة عند الحجز أو البيع. الحد الأدنى لا يظهر للمشترين.")}
            </p>
            {schedule && (
                <p className="text-sm font-arabic-body text-[var(--text)]">
                    {schedule.pct}% {tr("كل")} {schedule.interval_days}{" "}
                    {tr("يوم")} · {tr("الحد الأدنى")}: {schedule.floor_price}
                    {" · "}{schedule.status}
                    {schedule.next_drop_at && schedule.status === "active" && (
                        <>{" · "}{tr("التخفيض القادم")}{" "}
                            {new Date(schedule.next_drop_at).toLocaleString()}</>
                    )}
                </p>
            )}
            <div className="grid grid-cols-3 gap-2">
                <label className="text-xs font-arabic-body text-[var(--text-muted)]">
                    {tr("النسبة %")}
                    <input type="number" inputMode="numeric" min="1" max="30" className={field}
                        value={form.pct}
                        onChange={(e) => setForm({ ...form, pct: safeText(e?.target?.value, 20) })} />
                </label>
                <label className="text-xs font-arabic-body text-[var(--text-muted)]">
                    {tr("كل كم يوم")}
                    <input type="number" inputMode="numeric" min="1" max="30" className={field}
                        value={form.interval_days}
                        onChange={(e) => setForm({ ...form, interval_days: safeText(e?.target?.value, 20) })} />
                </label>
                <label className="text-xs font-arabic-body text-[var(--text-muted)]">
                    {tr("الحد الأدنى للسعر")}
                    <input type="number" inputMode="numeric" min="0" className={field}
                        value={form.floor_price}
                        onChange={(e) => setForm({ ...form, floor_price: safeText(e?.target?.value, 20) })} />
                </label>
            </div>
            <div className="flex flex-wrap gap-1.5">
                <button type="button" disabled={busy} className={primaryBtn}
                    data-testid="price-drop-save"
                    onClick={() => {
                        const payload = validDropForm(form);
                        if (!payload) { fail(null); return; }
                        run(() => api.put(
                            `/listings/${eid}/price-drop-schedule`, payload),
                            "تم تفعيل جدولة التخفيض"); // i18n-data: tr() key (toast copy via run())
                    }}>
                    {tr("تفعيل الجدولة")}
                </button>
                {schedule?.status === "active" && (
                    <button type="button" disabled={busy} className={ghostBtn}
                        onClick={() => run(() => api.post(
                            `/listings/${eid}/price-drop-schedule/pause`),
                            "تم إيقاف الجدولة مؤقتًا")}> // i18n-data: tr() key
                        {tr("إيقاف مؤقت")}
                    </button>
                )}
                {schedule?.status === "paused" && (
                    <button type="button" disabled={busy} className={ghostBtn}
                        onClick={() => run(() => api.post(
                            `/listings/${eid}/price-drop-schedule/resume`),
                            "تم استئناف الجدولة")}> // i18n-data: tr() key
                        {tr("استئناف")}
                    </button>
                )}
                {schedule && (
                    <button type="button" disabled={busy} className={dangerBtn}
                        onClick={() => run(() => api.delete(
                            `/listings/${eid}/price-drop-schedule`),
                            "تم إلغاء الجدولة")}> // i18n-data: tr() key
                        {tr("إلغاء الجدولة")}
                    </button>
                )}
            </div>
        </section>
    );
}

export function WantedMatches({ request, onChanged }) {
    const [items, setItems] = useState(null);
    const [responses, setResponses] = useState(null);
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const seqRef = useRef(0);
    const rec = isRecord(request) ? request : {};
    const requestId = safeId(rec.id);
    const eid = encodeURIComponent(requestId);
    const alertsOff = rec.alerts_enabled === false;
    const reqStatus = safeText(rec.status, 32);
    const load = useCallback(() => {
        if (!requestId) { setItems([]); return; }
        const seq = ++seqRef.current;
        api.get(`/buy-requests/${eid}/matches`)
            .then(({ data }) => {
                if (seq === seqRef.current) setItems(normMatches(data));
            })
            .catch(() => {
                if (seq === seqRef.current) setItems([]);
            });
        api.get(`/buy-requests/${eid}/responses`)
            .then(({ data }) => {
                if (seq !== seqRef.current) return;
                const rows = Array.isArray(data?.items) ? data.items : [];
                setResponses(rows.slice(0, 50).map((r) => ({
                    id: safeId(r?.id),
                    name: safeText(r?.responder_name, 120),
                    message: safeText(r?.message, 2000),
                    listingId: safeId(r?.listing_id),
                    listingTitle: safeText(r?.listing?.title, 200),
                    chatPath: safeText(r?.chat_path, 300),
                })).filter((r) => r.id));
            })
            .catch(() => {
                if (seq === seqRef.current) setResponses([]);
            });
    }, [requestId, eid]);
    useEffect(() => {
        seqRef.current += 1; busyRef.current = false; setBusy(false);
        setItems(null); load();
        return () => { seqRef.current += 1; };
    }, [load]);
    const guard = async (fn) => {
        if (busyRef.current || !requestId) return;
        busyRef.current = true; setBusy(true);
        try { await fn(); }
        catch (e) { fail(e); }
        finally { busyRef.current = false; setBusy(false); }
    };
    const toggleAlerts = () => guard(async () => {
        await api.put(`/buy-requests/${eid}/alerts`, {
            alerts_enabled: alertsOff,
        });
        toast.success(tr("تم حفظ إعداد التنبيهات"));
        load();
        if (typeof onChanged === "function") onChanged();
    });
    const remove = () => guard(async () => {
        if (!await confirmDialog(tr("حذف الطلب"))) return;
        await api.delete(`/buy-requests/${eid}`);
        toast.success(tr("تم حذف طلب الشراء"));
        if (typeof onChanged === "function") onChanged();
    });
    const close = () => guard(async () => {
        await api.post(`/buy-requests/${eid}/close`);
        toast.success(tr("تم إغلاق طلب الشراء"));
        load();
        if (typeof onChanged === "function") onChanged();
    });
    if (!requestId) return null;
    return (
        <div data-testid={`wanted-matches-${requestId}`}
            className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-3 space-y-2">
            <p className="font-arabic font-bold text-sm text-[var(--text)] flex items-center gap-1.5">
                <Target className="w-4 h-4 text-[var(--primary-text)]" />
                {tr("إعلانات مطابقة لطلبك")}
                {items !== null && <> ({items.length})</>}
            </p>
            {items?.length === 0 && (
                <p className="text-xs font-arabic-body text-[var(--text-muted)]">
                    {tr("لا مطابقات بعد؛ سنبلّغك عند ظهور إعلان مطابق في دولتك")}
                </p>
            )}
            <ul className="space-y-1">
                {(items || []).map((m) => (
                    <li key={m.id} className="text-sm font-arabic-body flex items-center gap-2">
                        {m.image && (
                            <img src={m.image} alt="" loading="lazy" decoding="async" width={48} height={48}
                                className="w-12 h-12 rounded-xl object-cover shrink-0" />
                        )}
                        {m.listingId ? (
                            <Link
                                to={`/listing/${encodeURIComponent(m.listingId)}`}
                                className="inline-flex min-h-[48px] items-center text-[var(--primary-text)] font-bold hover:underline">
                                {m.title}
                            </Link>
                        ) : (
                            <span className="inline-flex min-h-[48px] items-center font-bold">
                                {m.title}
                            </span>
                        )}
                        {m.price !== null && (
                            <span className="text-[var(--text-muted)]">
                                {" · "}{m.price}{" "}{m.currency}
                            </span>
                        )}
                        {m.city && (
                            <span className="text-[var(--text-muted)]">
                                {" · "}{m.city}
                            </span>
                        )}
                    </li>
                ))}
            </ul>
            <p className="font-arabic font-bold text-sm text-[var(--text)] pt-2">
                {tr("ردود البائعين")}
                {responses !== null && <> ({responses.length})</>}
            </p>
            {responses?.length === 0 && (
                <p className="text-xs font-arabic-body text-[var(--text-muted)]">
                    {tr("لا ردود بعد؛ سيصلك إشعار عند رد بائع")}
                </p>
            )}
            <ul className="space-y-2">
                {(responses || []).map((r) => (
                    <li key={r.id} data-testid={`buy-response-${r.id}`}
                        className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
                        <p className="text-sm font-arabic font-bold text-[var(--text)]">
                            {r.name || tr("بائع")}
                        </p>
                        <p className="text-sm font-arabic-body text-[var(--text-muted)] mt-1">
                            {r.message}
                        </p>
                        <div className="flex flex-wrap gap-2 mt-2">
                            {r.listingId && (
                                <Link to={`/listing/${encodeURIComponent(r.listingId)}`}
                                    className="text-xs font-arabic font-bold text-[var(--primary-text)] hover:underline">
                                    {r.listingTitle || tr("عرض إعلان البائع")}
                                </Link>
                            )}
                            {r.chatPath.startsWith("/chat") && (
                                <Link to={r.chatPath}
                                    className="text-xs font-arabic font-bold text-[var(--primary-text)] hover:underline">
                                    {tr("محادثة البائع")}
                                </Link>
                            )}
                        </div>
                    </li>
                ))}
            </ul>
            <div className="flex flex-wrap gap-1.5">
                <button type="button" disabled={busy} className={ghostBtn}
                    onClick={toggleAlerts}>
                    {alertsOff
                        ? tr("تفعيل تنبيهات المطابقة")
                        : tr("إيقاف تنبيهات المطابقة")}
                </button>
                {reqStatus === "open" && (
                    <button type="button" disabled={busy} className={dangerBtn}
                        onClick={close}>
                        {tr("وجدته — إغلاق الطلب")}
                    </button>
                )}
                <button type="button" disabled={busy} className={dangerBtn}
                    data-testid={`buy-request-delete-${requestId}`}
                    onClick={remove}>
                    {tr("حذف الطلب")}
                </button>
            </div>
        </div>
    );
}
