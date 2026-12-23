import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Coins, TrendingDown, Target } from "lucide-react";
import { toast } from "sonner";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

// Novel features UI: coin-stake meetup commitment (viewings),
// smart price-drop schedule (listing detail), wanted-ads matches
// (buy requests). Coins are earned-only points; a burned stake
// goes to the community pool, never to the counterparty.

const btn = "min-h-[48px] px-3 py-1.5 rounded-full text-xs font-arabic font-bold border transition-colors disabled:opacity-50";
const primaryBtn = `${btn} bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]`;
const ghostBtn = `${btn} bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]`;
const dangerBtn = `${btn} bg-red-500/10 text-red-600 border-red-500/40`;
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
const safeCode = (v) => safeText(v, 32).replace(/[^0-9]/g, "").slice(0, 6);
function normTiers(raw, useDefault) {
    if (!Array.isArray(raw)) return useDefault ? [5, 10, 20] : [];
    const seen = new Set(); const out = [];
    for (const t of raw) {
        const tier = safeInt(t, 1, 10000);
        if (tier === null || seen.has(tier)) continue;
        seen.add(tier); out.push(tier);
        if (out.length >= 10) break;
    }
    return out;
}
function normStakeSide(raw) {
    if (!isRecord(raw)) return { staked: false, amount: null, status: "" };
    const amount = safeAmount(raw.amount);
    return {
        staked: raw.staked === true && amount !== null,
        amount, status: safeText(raw.status, 64),
    };
}
function normStake(raw) {
    if (!isRecord(raw)) return null;
    return {
        mine: normStakeSide(raw.mine), theirs: normStakeSide(raw.theirs),
        tier: safeInt(raw.tier, 1, 10000),
        tiers: normTiers(raw.tiers, false),
        disputeUntil: safeDate(raw.dispute_until),
    };
}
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
        out.push({
            id, listingId, title,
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

export function StakePanel({ viewing, onChanged }) {
    const [busy, setBusy] = useState(false);
    const [myCode, setMyCode] = useState("");
    const [otherCode, setOtherCode] = useState("");
    const busyRef = useRef(false);
    const rec = isRecord(viewing) ? viewing : {};
    const viewingId = safeId(rec.id);
    const status = safeText(rec.status, 32);
    const stake = normStake(rec.stake);
    useEffect(() => {
        busyRef.current = false; setBusy(false);
        setMyCode(""); setOtherCode("");
    }, [viewingId]);
    if (!viewingId || (status !== "accepted" && !stake)) return null;
    const proposed = safeDate(rec.proposed_at);
    const past = !!proposed && proposed.getTime() <= Date.now();
    const eid = encodeURIComponent(viewingId);
    const act = async (path, body, successKey) => {
        if (busyRef.current) return null;
        busyRef.current = true; setBusy(true);
        try {
            const { data } = await api.post(path, isRecord(body) ? body : {});
            const code = safeText(data?.stake?.my_checkin_code, 32)
                || safeText(data?.my_checkin_code, 32);
            if (code) setMyCode(code);
            toast.success(tr(safeText(successKey, 200)));
            if (typeof onChanged === "function") onChanged();
            return data;
        } catch (e) { fail(e); return null; }
        finally { busyRef.current = false; setBusy(false); }
    };
    const dispute = async () => {
        if (busyRef.current) return;
        busyRef.current = true; setBusy(true);
        try {
            const reason = safeText(await promptDialog(
                tr("سبب الاعتراض على حرق رهان الجدية")), 1000);
            if (!reason) return;
            await api.post(`/viewings/${eid}/stake/dispute`, { reason });
            toast.success(tr("تم إرسال الاعتراض"));
            if (typeof onChanged === "function") onChanged();
        } catch (e) { fail(e); }
        finally { busyRef.current = false; setBusy(false); }
    };
    return (
        <div data-testid={`stake-${viewingId}`}
            className="rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-3 space-y-2">
            <p className="font-arabic font-bold text-sm text-[var(--text)] flex items-center gap-1.5">
                <Coins className="w-4 h-4 text-[var(--primary)]" />
                {tr("رهان الجدية بالـCoins")}
            </p>
            <p className="text-xs font-arabic-body text-[var(--text-muted)]">
                {tr("احجز Coins مكتسبة لتأكيد حضورك؛ تُسترد كاملة عند تسجيل الحضور، وتُحرق لصالح صندوق المجتمع عند عدم الحضور بعد فترة السماح، مع مهلة اعتراض. لا تذهب أبدًا للطرف الآخر.")}
            </p>
            {stake && (
                <p className="text-xs font-arabic-body text-[var(--text)]">
                    {tr("رهانك")}: {stake.mine.staked
                        ? `${stake.mine.amount} Coins · ${stake.mine.status}`
                        : tr("لا رهان")}
                    {" · "}{tr("رهان الطرف الآخر")}: {stake.theirs.staked
                        ? `${stake.theirs.amount} Coins · ${stake.theirs.status}`
                        : tr("لا رهان")}
                    {stake.disputeUntil && stake.mine.status === "pending_burn" && (
                        <>{" · "}{tr("الاعتراض حتى")}{" "}
                            {stake.disputeUntil.toLocaleString()}</>
                    )}
                </p>
            )}
            {myCode && (
                <p className="text-sm font-arabic font-black text-[var(--text)]">
                    {tr("رمز حضورك")}: <span dir="ltr">{myCode}</span>
                    <span className="block text-xs font-arabic-body font-normal text-[var(--text-muted)]">
                        {tr("أظهره للطرف الآخر عند المقابلة ليؤكد حضوركما معًا")}
                    </span>
                </p>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
                {!past && status === "accepted"
                    && !stake?.mine?.staked
                    && (stake ? stake.tiers : normTiers(null, true))
                        .filter((tier) => !stake || tier === stake.tier)
                        .map((tier) => (
                            <button key={tier} type="button" disabled={busy}
                                data-testid={`stake-place-${viewingId}-${tier}`}
                                className={primaryBtn}
                                onClick={() => act(`/viewings/${eid}/stake`, { tier },
                                    "تم حجز رهان الجدية")}> // i18n-data: tr() key
                                {tr("احجز")} {tier} Coins
                            </button>
                        ))}
                {stake?.mine?.staked && !past && (
                    <button type="button" disabled={busy}
                        className={ghostBtn}
                        onClick={async () => {
                            if (busyRef.current) return;
                            busyRef.current = true; setBusy(true);
                            try {
                                const { data } = await api.post(
                                    `/viewings/${eid}/stake/code`, {});
                                const code = safeText(
                                    data?.my_checkin_code, 32);
                                if (code) setMyCode(code);
                                toast.success(tr("تم إنشاء رمز حضور جديد"));
                            } catch (e) { fail(e); }
                            finally { busyRef.current = false; setBusy(false); }
                        }}>
                        {tr("إظهار رمز حضوري")}
                    </button>
                )}
                {stake && status === "accepted" && (
                    <>
                        <input value={otherCode}
                            onChange={(e) => setOtherCode(
                                safeCode(e?.target?.value))}
                            inputMode="numeric" maxLength={6}
                            aria-label={tr("رمز حضور الطرف الآخر")}
                            placeholder={tr("رمز حضور الطرف الآخر")}
                            className={`${field} max-w-44`} />
                        <button type="button" disabled={busy}
                            data-testid={`stake-checkin-${viewingId}`}
                            className={primaryBtn}
                            onClick={() => act(`/viewings/${eid}/check-in`,
                                otherCode ? { code: otherCode } : {},
                                "تم تسجيل حضورك")}> // i18n-data: tr() key
                            {tr("سجّل حضوري")}
                        </button>
                    </>
                )}
                {stake?.mine?.status === "pending_burn" && (
                    <button type="button" disabled={busy}
                        data-testid={`stake-dispute-${viewingId}`}
                        className={dangerBtn} onClick={dispute}>
                        {tr("اعترض على الحرق")}
                    </button>
                )}
            </div>
        </div>
    );
}

export function PriceDropLabel({ listing }) {
    const raw = isRecord(listing) ? listing.auto_price_drop : null;
    if (!isRecord(raw) || raw.active !== true) return null;
    const label = normSchedule(raw);
    if (!label) return null;
    return (
        <p data-testid="price-drop-label"
            className="inline-flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--primary)] bg-[var(--primary)]/10 border border-[var(--primary)]/30 rounded-full px-2.5 py-1">
            <TrendingDown className="w-3.5 h-3.5" />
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
                <TrendingDown className="w-4 h-4 text-[var(--primary)]" />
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
                    <input type="number" min="1" max="30" className={field}
                        value={form.pct}
                        onChange={(e) => setForm({ ...form, pct: safeText(e?.target?.value, 20) })} />
                </label>
                <label className="text-xs font-arabic-body text-[var(--text-muted)]">
                    {tr("كل كم يوم")}
                    <input type="number" min="1" max="30" className={field}
                        value={form.interval_days}
                        onChange={(e) => setForm({ ...form, interval_days: safeText(e?.target?.value, 20) })} />
                </label>
                <label className="text-xs font-arabic-body text-[var(--text-muted)]">
                    {tr("الحد الأدنى للسعر")}
                    <input type="number" min="0" className={field}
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
    });
    if (!requestId) return null;
    return (
        <div data-testid={`wanted-matches-${requestId}`}
            className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-3 space-y-2">
            <p className="font-arabic font-bold text-sm text-[var(--text)] flex items-center gap-1.5">
                <Target className="w-4 h-4 text-[var(--primary)]" />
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
                    <li key={m.id} className="text-sm font-arabic-body">
                        {m.listingId ? (
                            <Link
                                to={`/listing/${encodeURIComponent(m.listingId)}`}
                                className="inline-flex min-h-[48px] items-center text-[var(--primary)] font-bold hover:underline">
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
