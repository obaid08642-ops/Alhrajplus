import { useCallback, useEffect, useState } from "react";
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

const btn = "px-3 py-1.5 rounded-full text-xs font-arabic font-bold border transition-colors disabled:opacity-50";
const primaryBtn = `${btn} bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]`;
const ghostBtn = `${btn} bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]`;
const dangerBtn = `${btn} bg-red-500/10 text-red-600 border-red-500/40`;
const field = "px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] text-sm font-arabic-body text-[var(--text)] w-full";

function fail(e) {
    toast.error(formatApiError(e.response?.data?.detail)
        || tr("تعذر تنفيذ الإجراء"));
}

export function StakePanel({ viewing, onChanged }) {
    const [busy, setBusy] = useState(false);
    const [myCode, setMyCode] = useState("");
    const [otherCode, setOtherCode] = useState("");
    const stake = viewing.stake;
    if (viewing.status !== "accepted" && !stake) return null;
    const past = viewing.proposed_at
        && new Date(viewing.proposed_at).getTime() <= Date.now();
    const act = async (path, body, successKey) => {
        setBusy(true);
        try {
            const { data } = await api.post(path, body || {});
            if (data?.stake?.my_checkin_code) {
                setMyCode(data.stake.my_checkin_code);
            }
            if (data?.my_checkin_code) setMyCode(data.my_checkin_code);
            toast.success(tr(successKey));
            onChanged?.();
            return data;
        } catch (e) { fail(e); return null; }
        finally { setBusy(false); }
    };
    const dispute = async () => {
        const reason = await promptDialog(
            tr("سبب الاعتراض على حرق رهان الجدية"));
        if (!reason || !reason.trim()) return;
        setBusy(true);
        try {
            await api.post(`/viewings/${viewing.id}/stake/dispute`,
                { reason: reason.trim() });
            toast.success(tr("تم إرسال الاعتراض"));
            onChanged?.();
        } catch (e) { fail(e); }
        finally { setBusy(false); }
    };
    return (
        <div data-testid={`stake-${viewing.id}`}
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
                    {stake.dispute_until && stake.mine.status === "pending_burn" && (
                        <>{" · "}{tr("الاعتراض حتى")}{" "}
                            {new Date(stake.dispute_until).toLocaleString()}</>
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
                {!past && viewing.status === "accepted"
                    && !stake?.mine?.staked && (stake?.tiers || [5, 10, 20])
                        .filter((tier) => !stake || tier === stake.tier)
                        .map((tier) => (
                            <button key={tier} type="button" disabled={busy}
                                data-testid={`stake-place-${viewing.id}-${tier}`}
                                className={primaryBtn}
                                onClick={() => act(`/viewings/${viewing.id}/stake`, { tier },
                                    "تم حجز رهان الجدية")}> // i18n-data: tr() key
                                {tr("احجز")} {tier} Coins
                            </button>
                        ))}
                {stake?.mine?.staked && !past && (
                    <button type="button" disabled={busy}
                        className={ghostBtn}
                        onClick={async () => {
                            setBusy(true);
                            try {
                                const { data } = await api.post(
                                    `/viewings/${viewing.id}/stake/code`, {});
                                if (data?.my_checkin_code) {
                                    setMyCode(data.my_checkin_code);
                                }
                                toast.success(tr("تم إنشاء رمز حضور جديد"));
                            } catch (e) { fail(e); }
                            finally { setBusy(false); }
                        }}>
                        {tr("إظهار رمز حضوري")}
                    </button>
                )}
                {stake && viewing.status === "accepted" && (
                    <>
                        <input value={otherCode}
                            onChange={(e) => setOtherCode(e.target.value)}
                            inputMode="numeric" maxLength={6}
                            aria-label={tr("رمز حضور الطرف الآخر")}
                            placeholder={tr("رمز حضور الطرف الآخر")}
                            className={`${field} max-w-44`} />
                        <button type="button" disabled={busy}
                            data-testid={`stake-checkin-${viewing.id}`}
                            className={primaryBtn}
                            onClick={() => act(`/viewings/${viewing.id}/check-in`,
                                otherCode.trim()
                                    ? { code: otherCode.trim() } : {},
                                "تم تسجيل حضورك")}> // i18n-data: tr() key
                            {tr("سجّل حضوري")}
                        </button>
                    </>
                )}
                {stake?.mine?.status === "pending_burn" && (
                    <button type="button" disabled={busy}
                        data-testid={`stake-dispute-${viewing.id}`}
                        className={dangerBtn} onClick={dispute}>
                        {tr("اعترض على الحرق")}
                    </button>
                )}
            </div>
        </div>
    );
}

export function PriceDropLabel({ listing }) {
    const label = listing?.auto_price_drop;
    if (!label?.active) return null;
    return (
        <p data-testid="price-drop-label"
            className="inline-flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--primary)] bg-[var(--primary)]/10 border border-[var(--primary)]/30 rounded-full px-2.5 py-1">
            <TrendingDown className="w-3.5 h-3.5" />
            {tr("السعر ينخفض تلقائيًا")} {label.pct}%{" "}
            {tr("كل")} {label.interval_days} {tr("يوم")}
            {label.next_drop_at && (
                <>{" · "}{tr("التخفيض القادم")}{" "}
                    {new Date(label.next_drop_at).toLocaleDateString()}</>
            )}
        </p>
    );
}

export function PriceDropPanel({ listing }) {
    const [schedule, setSchedule] = useState(null);
    const [form, setForm] = useState({ pct: 5, interval_days: 7, floor_price: "" });
    const [busy, setBusy] = useState(false);
    const load = useCallback(() => {
        api.get(`/listings/${listing.id}/price-drop-schedule`)
            .then(({ data }) => setSchedule(data?.schedule || null))
            .catch(() => setSchedule(null));
    }, [listing.id]);
    useEffect(() => { load(); }, [load]);
    const run = async (fn, successKey) => {
        setBusy(true);
        try { await fn(); toast.success(tr(successKey)); load(); }
        catch (e) { fail(e); }
        finally { setBusy(false); }
    };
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
                        onChange={(e) => setForm({ ...form, pct: e.target.value })} />
                </label>
                <label className="text-xs font-arabic-body text-[var(--text-muted)]">
                    {tr("كل كم يوم")}
                    <input type="number" min="1" max="30" className={field}
                        value={form.interval_days}
                        onChange={(e) => setForm({ ...form, interval_days: e.target.value })} />
                </label>
                <label className="text-xs font-arabic-body text-[var(--text-muted)]">
                    {tr("الحد الأدنى للسعر")}
                    <input type="number" min="0" className={field}
                        value={form.floor_price}
                        onChange={(e) => setForm({ ...form, floor_price: e.target.value })} />
                </label>
            </div>
            <div className="flex flex-wrap gap-1.5">
                <button type="button" disabled={busy} className={primaryBtn}
                    data-testid="price-drop-save"
                    onClick={() => run(() => api.put(
                        `/listings/${listing.id}/price-drop-schedule`, {
                            pct: Number(form.pct),
                            interval_days: Number(form.interval_days),
                            floor_price: Number(form.floor_price),
                        }), "تم تفعيل جدولة التخفيض")}> // i18n-data: tr() key
                    {tr("تفعيل الجدولة")}
                </button>
                {schedule?.status === "active" && (
                    <button type="button" disabled={busy} className={ghostBtn}
                        onClick={() => run(() => api.post(
                            `/listings/${listing.id}/price-drop-schedule/pause`),
                            "تم إيقاف الجدولة مؤقتًا")}> // i18n-data: tr() key
                        {tr("إيقاف مؤقت")}
                    </button>
                )}
                {schedule?.status === "paused" && (
                    <button type="button" disabled={busy} className={ghostBtn}
                        onClick={() => run(() => api.post(
                            `/listings/${listing.id}/price-drop-schedule/resume`),
                            "تم استئناف الجدولة")}> // i18n-data: tr() key
                        {tr("استئناف")}
                    </button>
                )}
                {schedule && (
                    <button type="button" disabled={busy} className={dangerBtn}
                        onClick={() => run(() => api.delete(
                            `/listings/${listing.id}/price-drop-schedule`),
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
    const load = useCallback(() => {
        api.get(`/buy-requests/${request.id}/matches`)
            .then(({ data }) => setItems(data?.items || []))
            .catch(() => setItems([]));
    }, [request.id]);
    useEffect(() => { load(); }, [load]);
    const toggleAlerts = async () => {
        setBusy(true);
        try {
            await api.put(`/buy-requests/${request.id}/alerts`, {
                alerts_enabled: request.alerts_enabled === false,
            });
            toast.success(tr("تم حفظ إعداد التنبيهات"));
            load();
        } catch (e) { fail(e); }
        finally { setBusy(false); }
    };
    const remove = async () => {
        if (!await confirmDialog(tr("حذف الطلب"))) return;
        setBusy(true);
        try {
            await api.delete(`/buy-requests/${request.id}`);
            toast.success(tr("تم حذف طلب الشراء"));
            onChanged?.();
        } catch (e) { fail(e); }
        finally { setBusy(false); }
    };
    const close = async () => {
        setBusy(true);
        try {
            await api.post(`/buy-requests/${request.id}/close`);
            toast.success(tr("تم إغلاق طلب الشراء"));
            load();
        } catch (e) { fail(e); }
        finally { setBusy(false); }
    };
    return (
        <div data-testid={`wanted-matches-${request.id}`}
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
                        <Link to={`/listing/${m.listing_id}`}
                            className="text-[var(--primary)] font-bold hover:underline">
                            {m.listing?.title || m.listing_title}
                        </Link>
                        {m.listing?.price != null && (
                            <span className="text-[var(--text-muted)]">
                                {" · "}{m.listing.price}{" "}
                                {m.listing.currency || ""}
                            </span>
                        )}
                    </li>
                ))}
            </ul>
            <div className="flex flex-wrap gap-1.5">
                <button type="button" disabled={busy} className={ghostBtn}
                    onClick={toggleAlerts}>
                    {request.alerts_enabled === false
                        ? tr("تفعيل تنبيهات المطابقة")
                        : tr("إيقاف تنبيهات المطابقة")}
                </button>
                {request.status === "open" && (
                    <button type="button" disabled={busy} className={dangerBtn}
                        onClick={close}>
                        {tr("وجدته — إغلاق الطلب")}
                    </button>
                )}
                <button type="button" disabled={busy} className={dangerBtn}
                    data-testid={`buy-request-delete-${request.id}`}
                    onClick={remove}>
                    {tr("حذف الطلب")}
                </button>
            </div>
        </div>
    );
}
