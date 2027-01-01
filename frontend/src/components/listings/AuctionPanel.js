import { currencyLabelFor, majorToMinor, minorToMajor } from "../../lib/currency";
import { useEffect, useRef, useState } from "react";
import { Gavel, Clock, Users, Zap, ShieldCheck, ShieldAlert, Wifi, WifiOff, BadgeCheck, Flag, Ban, RotateCcw } from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { tr, useI18n } from "@/contexts/I18nContext";
import { useAuctionLive } from "@/hooks/useAuctionLive";
import { confirmDialog } from "@/lib/appDialog";
import { bidSummary } from "@/lib/bidGuard";
import { REPORT_REASONS, REPORT_REASON_LABELS, normalizeReportReason } from "@/lib/reportReasons";
import AnimatedNumber, { animatedNumberLocales } from "@/components/ui/AnimatedNumber";

// Server prices in true ISO minor units (*_minor; x1000 for
// KWD/BHD/OMR) with major aliases; the UI works in major units.
// Alias wins, else minor converted at the listing currency scale.
const majorOf = (alias, minor, currency) => {
    const a = Number(alias);
    if (Number.isFinite(a) && a > 0) return a;
    const m = Number(minor);
    return Number.isFinite(m) && m > 0
        ? (minorToMajor(m, currency) ?? m / 100) : 0;
};
// Unique per attempt: a retry after an error is a new attempt with a
// fresh id (the server dedupes bids/buy-now on this id).
const newClientBidId = () => (typeof crypto !== "undefined"
    && typeof crypto.randomUUID === "function")
    ? crypto.randomUUID()
    : `bid_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
const cleanBidRow = (b) => (b && typeof b === "object" ? {
    id: b.id, seq: b.seq, kind: b.kind, verified: b.verified === true,
    bidder_name: typeof b.bidder_name === "string" ? b.bidder_name : "",
    amount: majorOf(b.amount, b.amount_minor),
} : null);

/**
 * Auction inside the listing detail page (Phase 4 slice 4D-4): current
 * bid, countdown, bidders/history, reserve-met indicator (the reserve
 * price itself never leaves the server), buy-now, and inline bidding —
 * no trip to the auctions page. Live via the existing WebSocket;
 * REST history refreshes on every live event. Legacy auctions-category
 * listings render identically (server auction_state covers both).
 */
/** Owner-only: turn this active listing into an auction. Terms use
 * the canonical minor-unit contract; no money moves on-platform. */
export function CreateAuctionPanel({ listing }) {
    const [start, setStart] = useState(() => String(Number(listing.price) > 0 ? Number(listing.price) : ""));
    const [days, setDays] = useState(7);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState("");
    const [done, setDone] = useState(false);
    const currency = currencyLabelFor(listing);
    const submit = async (e) => {
        e.preventDefault();
        const val = parseFloat(start);
        if (!Number.isFinite(val) || val <= 0) { setErr(tr("السعر الابتدائي")); return; }
        if (!await confirmDialog(`${tr("المزاد")}: ${val} ${currency} · ${days} ${tr("ي")}؟ ${tr("متابعة؟")}`)) return;
        setErr(""); setBusy(true);
        try {
            const startMinor = majorToMinor(val, listing.currency_code || listing.country_code);
            await api.post(`/auctions/${listing.id}`, {
                start_price_minor: startMinor,
                min_increment_minor: Math.max(100, Math.round(startMinor * 0.01)),
                ends_at: Date.now() + days * 24 * 3600 * 1000,
            });
            setDone(true);
        } catch (e2) {
            setErr(formatApiError(e2.response?.data?.detail) || tr("حدث خطأ"));
        } finally { setBusy(false); }
    };
    if (done) return (
        <div data-testid="auction-created" className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--accent)]/40 font-arabic font-bold text-sm text-[var(--success)]">
            <BadgeCheck className="w-4 h-4 inline-block align-[-2px]" /> {tr("المزاد")}
        </div>
    );
    return (
        <form onSubmit={submit} data-testid="auction-create-panel" className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
            <h2 className="font-arabic font-black text-lg text-[var(--text)] flex items-center gap-2 mb-3">
                <Gavel className="w-5 h-5 text-[var(--accent-text)]" /> {tr("المزاد")}
            </h2>
            <div className="flex flex-wrap gap-2">
                <input aria-label={tr("السعر الابتدائي")} data-testid="auction-create-start" type="number" inputMode="numeric" min="1" value={start}
                    onChange={(e) => setStart(e.target.value)}
                    className="flex-1 min-w-[140px] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-3 text-base font-bold text-[var(--text)] outline-none focus:border-[var(--primary)] font-latin" />
                <select aria-label={tr("مدة المزاد")} data-testid="auction-create-days" value={days}
                    onChange={(e) => setDays([3, 7, 14].includes(Number(e.target.value)) ? Number(e.target.value) : 7)}
                    className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-3 font-arabic font-bold text-sm text-[var(--text)]">
                    {[3, 7, 14].map((d) => <option key={d} value={d}>{d} {tr("ي")}</option>)}
                </select>
                <button type="submit" data-testid="auction-create-submit" disabled={busy || !start}
                    className="bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] px-5 py-3 rounded-xl font-arabic font-bold text-sm disabled:opacity-50">
                    {busy ? tr("جاري التحميل...") : tr("بدء المزاد")}
                </button>
            </div>
            {err && <div data-testid="auction-create-error" className="text-xs text-[var(--danger)] font-arabic-body mt-2">{err}</div>}
        </form>
    );
}

export default function AuctionPanel({ listing, user, isOwner, onLogin, initialAmount }) {
    const { lang } = useI18n();
    const state = listing.auction_state || {};
    const live = useAuctionLive(listing.id, listing.country_code);
    const [bids, setBids] = useState([]);
    // Resumed bid: the amount typed before sign-in prefills the box
    // and counts as touched, so the live-minimum prefill below never
    // overwrites the guest's own number.
    const resumedAmount = typeof initialAmount === "string"
        && /^\d{1,13}(\.\d{1,2})?$/.test(initialAmount) ? initialAmount : "";
    const [amount, setAmount] = useState(resumedAmount);
    const amountTouchedRef = useRef(!!resumedAmount);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState("");
    const [notice, setNotice] = useState("");
    const [convoId, setConvoId] = useState("");
    const [endedLocal, setEndedLocal] = useState(false);
    const [cancelledLocal, setCancelledLocal] = useState(false);
    const [relistedEndAt, setRelistedEndAt] = useState(null);
    const [showReport, setShowReport] = useState(false);
    const [reportReason, setReportReason] = useState("other");
    const [reportDetails, setReportDetails] = useState("");

    const currency = currencyLabelFor(listing);
    const starting = majorOf(state.starting_bid, state.start_price_minor, listing.currency_code || listing.country_code)
        || Number(listing.price) || 0;
    const stateCurrent = majorOf(state.current_bid, state.current_price_minor, listing.currency_code || listing.country_code);
    const topAmount = Number(live.topBid?.amount) || Number(bids[0]?.amount)
        || ((state.bid_count || bids.length) > 0 ? stateCurrent : 0) || 0;
    const current = topAmount || starting;
    const bidCount = live.bidCount || state.bid_count || bids.length;
    const minIncrement = majorOf(state.min_increment, state.min_increment_minor, listing.currency_code || listing.country_code) || 1;
    const minRequired = current + minIncrement;
    useEffect(() => {
        if (!amountTouchedRef.current && minRequired > 0) setAmount(String(minRequired));
    }, [minRequired]);
    const buyNow = majorOf(state.buy_now_price, state.buy_now_price_minor, listing.currency_code || listing.country_code);
    const endAt = relistedEndAt || live.auctionEndAt || state.auction_end_at
        || (Number(state.ends_at) > 0 ? new Date(Number(state.ends_at)).toISOString() : null)
        || listing.auction_end_at || listing.custom_fields?.end_time;
    const ended = !relistedEndAt && (endedLocal || cancelledLocal || state.ended
        || live.ended || live.status === "ended" || live.status === "sold"
        || ["ended", "sold", "cancelled"].includes(state.status)
        || listing.status === "ended"
        || (endAt && new Date(endAt).getTime() <= Date.now()));
    const reserveMet = state.has_reserve
        ? (live.reserveMet ?? state.reserve_met ?? false)
        : null;
    const fmt = (n) => Number(n).toLocaleString(lang === "ar" ? "ar-SA" : "en-US");

    useEffect(() => {
        let cancelled = false;
        api.get(`/auctions/${listing.id}/bids`)
            .then(({ data }) => {
                if (cancelled) return;
                const rows = Array.isArray(data) ? data
                    : (Array.isArray(data?.bids) ? data.bids : []);
                setBids(rows.map(cleanBidRow).filter(Boolean));
            })
            .catch(() => { if (!cancelled) setBids([]); });
        return () => { cancelled = true; };
    }, [listing.id, live.lastEventAt]);

    const submitBid = async (e) => {
        e.preventDefault();
        if (!user) { onLogin?.(amount, "bid"); return; }
        const val = parseFloat(amount);
        if (!Number.isFinite(val) || val < minRequired) {
            setErr(`${tr("الحد الأدنى للمزايدة")}: ${fmt(minRequired)} (${tr("زيادة لا تقل عن")} ${fmt(minIncrement)})`);
            return;
        }
        // P4: summary confirmation + >=10x extra-zero guard.
        const summary = bidSummary({ amount: val, current, starting, minRequired });
        const summaryText = `${tr("المزايدة على")} ${listing.title || ""}\n`
            + `${tr("مبلغ المزايدة")}: ${fmt(val)} ${currency}\n`
            + `${topAmount ? tr("أعلى مزايدة") : tr("السعر الابتدائي")}: ${fmt(current)} ${currency}\n`
            + `${tr("متابعة؟")}`;
        if (!await confirmDialog(summaryText)) return;
        if (summary.tenfold && !await confirmDialog(
            `${tr("تنبيه: مبلغك عشرة أضعاف السعر الحالي أو أكثر — تحقق من صفر زائد")}\n`
            + `${tr("مبلغ المزايدة")}: ${fmt(val)} ${currency}\n${tr("متابعة؟")}`)) return;
        setErr(""); setNotice(""); setBusy(true);
        try {
            await api.post(`/auctions/${listing.id}/bid`, { amount_minor: majorToMinor(val, listing.currency_code || listing.country_code), client_bid_id: newClientBidId() });
            amountTouchedRef.current = false;
            setAmount("");
            setNotice(tr("تم إيداع مزايدتك — أنت الأعلى الآن"));
        } catch (e2) {
            setErr(formatApiError(e2.response?.data?.detail) || tr("تعذر إيداع المزايدة"));
        } finally { setBusy(false); }
    };

    const submitBuyNow = async () => {
        if (!user) { onLogin?.("", "bid"); return; }
        if (!await confirmDialog(`${tr("شراء فوري بسعر")} ${fmt(buyNow)} ${currency}؟ ${tr("سيُغلق المزاد وتُفتح محادثة مع البائع — لا دفع عبر المنصة، تتفقان مباشرة على الاستلام والدفع.")} ${tr("متابعة؟")}`)) return;
        setErr(""); setNotice(""); setBusy(true);
        try {
            const { data } = await api.post(`/auctions/${listing.id}/buy-now`, { client_bid_id: newClientBidId() });
            if (typeof data?.conversation_id === "string" && data.conversation_id) setConvoId(data.conversation_id);
            setEndedLocal(true);
            setNotice(tr("مبروك! اشتريت بسعر الشراء الفوري — تواصل مع البائع لإتمام البيع مباشرة"));
        } catch (e2) {
            setErr(formatApiError(e2.response?.data?.detail) || tr("تعذر الشراء الفوري"));
        } finally { setBusy(false); }
    };

    // Owner-only, before the first bid (server enforces too).
    const submitCancel = async () => {
        if (!await confirmDialog(`${tr("إلغاء")} ${tr("المزاد")}؟ ${tr("متابعة؟")}`)) return;
        setErr(""); setNotice(""); setBusy(true);
        try {
            await api.post(`/auctions/${listing.id}/cancel`);
            setCancelledLocal(true);
            setNotice(`${tr("تم")} ${tr("إلغاء")} ${tr("المزاد")}`);
        } catch (e2) {
            setErr(formatApiError(e2.response?.data?.detail) || tr("حدث خطأ"));
        } finally { setBusy(false); }
    };

    // Owner-only, after the auction ended/cancelled: same terms by
    // default, fresh 7-day window (server may apply its own defaults).
    const submitRelist = async () => {
        if (!await confirmDialog(tr("سيتم إعادة نشر الإعلان في أعلى القائمة. متابعة؟"))) return;
        const endsAt = Date.now() + 7 * 24 * 3600 * 1000;
        const terms = {
            start_price_minor: majorToMinor(starting, listing.currency_code || listing.country_code),
            min_increment_minor: majorToMinor(minIncrement, listing.currency_code || listing.country_code),
            ...(buyNow > 0 ? { buy_now_price_minor: majorToMinor(buyNow, listing.currency_code || listing.country_code) } : {}),
            ends_at: endsAt,
        };
        setErr(""); setNotice(""); setBusy(true);
        try {
            await api.post(`/auctions/${listing.id}/relist`, { auction: terms, ...terms });
            setCancelledLocal(false);
            setEndedLocal(false);
            setRelistedEndAt(new Date(endsAt).toISOString());
            setNotice(tr("تم التجديد"));
        } catch (e2) {
            setErr(formatApiError(e2.response?.data?.detail) || tr("تعذر التجديد"));
        } finally { setBusy(false); }
    };

    const submitReport = async () => {
        if (!user) { onLogin?.("", "report"); return; }
        const reason = normalizeReportReason(reportReason);
        setErr(""); setNotice(""); setBusy(true);
        try {
            await api.post(`/auctions/${listing.id}/report`,
                { reason, details: reportDetails.trim().slice(0, 1000) });
            setShowReport(false);
            setReportDetails("");
            setNotice(tr("تم استلام بلاغك"));
        } catch (e2) {
            setErr(formatApiError(e2.response?.data?.detail) || tr("تعذر إرسال البلاغ"));
        } finally { setBusy(false); }
    };

    return (
        <div id="auction-panel" data-testid="auction-panel" className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--accent)]/40">
            <div className="flex items-center justify-between mb-3">
                <h2 className="font-arabic font-black text-lg text-[var(--text)] flex items-center gap-2">
                    <Gavel className="w-5 h-5 text-[var(--accent-text)]" /> {tr("المزاد")}
                </h2>
                {!ended && (
                    <span data-testid="auction-live-status" className={`inline-flex items-center gap-1 text-[12px] font-arabic font-bold px-2 py-1 rounded-full ${live.connected ? "bg-[var(--success)]/15 text-[var(--success)] " : "bg-[var(--warning)]/15 text-[var(--warning)] "}`}>
                        {live.connected ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
                        {live.connected ? tr("مباشر") : tr("جاري الاتصال")}
                    </span>
                )}
            </div>

            <div className="bg-[var(--surface-elevated)] rounded-2xl p-4 flex flex-wrap items-end justify-between gap-3 mb-3">
                <div>
                    <div className="text-[12px] text-[var(--text-muted)] font-arabic-body">
                        {ended ? tr("السعر النهائي") : topAmount ? tr("أعلى مزايدة") : tr("السعر الابتدائي")}
                    </div>
                    <div data-testid="auction-current-bid" className="font-latin font-black text-3xl text-[var(--accent-text)]">
                        <AnimatedNumber value={current} eager
                            locales={animatedNumberLocales(lang)} />{" "}
                        <span className="text-xs font-arabic">{currency}</span>
                    </div>
                    {starting > 0 && topAmount > 0 && (
                        <div className="text-[12px] text-[var(--text-muted)] font-arabic-body">{tr("بدأ من")} {fmt(starting)} {currency}</div>
                    )}
                </div>
                <div className="text-end space-y-1">
                    <div data-testid="auction-bid-count" className="flex items-center gap-1 text-sm font-arabic font-bold text-[var(--text)] justify-end">
                        <Users className="w-4 h-4" /> <AnimatedNumber value={bidCount} eager locales={animatedNumberLocales(lang)} /> {tr("مزايدة")}
                    </div>
                    <AuctionCountdown iso={endAt} ended={ended} />
                </div>
            </div>

            {state.has_reserve && !ended && (
                <div data-testid="auction-reserve" className={`flex items-center gap-1.5 text-xs font-arabic font-bold mb-3 ${reserveMet ? "text-[var(--success)]" : "text-[var(--warning)]"}`}>
                    {reserveMet ? <ShieldCheck className="w-4 h-4" /> : <ShieldAlert className="w-4 h-4" />}
                    {reserveMet ? tr("تم بلوغ السعر الاحتياطي") : tr("لم يُبلغ السعر الاحتياطي بعد")}
                </div>
            )}

            {ended ? (
                <>
                    <div data-testid="auction-ended" className="rounded-2xl bg-[var(--secondary)]/10 border border-[var(--border)]/30 px-4 py-3 text-center font-arabic font-black text-[var(--text)]">
                        {cancelledLocal || state.status === "cancelled" ? `${tr("إلغاء")} ${tr("المزاد")}` : tr("انتهى المزاد")}
                        {topAmount > 0 && <span className="font-arabic-body font-bold text-[var(--text-muted)]"> — {tr("أعلى مزايدة")} {fmt(topAmount)} {currency}</span>}
                    </div>
                    {isOwner && (cancelledLocal || state.status === "cancelled"
                        || bidCount === 0 || (state.has_reserve && !reserveMet)) && (
                        <button type="button" data-testid="auction-relist" onClick={submitRelist} disabled={busy} className="w-full mt-2 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] py-3 rounded-xl font-arabic font-bold text-sm disabled:opacity-50 flex items-center justify-center gap-2">
                            <RotateCcw className="w-4 h-4" /> {busy ? tr("جاري التحميل...") : tr("تجديد الإعلان")}
                        </button>
                    )}
                </>
            ) : isOwner ? (
                <>
                    <div className="text-xs font-arabic-body text-[var(--text-muted)] text-center py-1">
                        {tr("هذا مزادك — تابع المزايدات هنا مباشرة")}
                    </div>
                    {bidCount === 0 && (
                        <button type="button" data-testid="auction-cancel" onClick={submitCancel} disabled={busy} className="w-full mt-1 border border-[var(--danger)]/40 text-[var(--danger)] py-2.5 rounded-xl font-arabic font-bold text-sm disabled:opacity-50 flex items-center justify-center gap-2">
                            <Ban className="w-4 h-4" /> {busy ? tr("جاري التحميل...") : `${tr("إلغاء")} ${tr("المزاد")}`}
                        </button>
                    )}
                </>
            ) : (
                <>
                    <form onSubmit={submitBid} className="space-y-2">
                        <label className="block text-xs font-arabic font-bold text-[var(--text)]">
                            {tr("مبلغ المزايدة")} <span className="text-[var(--text-muted)] font-arabic-body">({tr("الحد الأدنى")}: {fmt(minRequired)} {currency})</span>
                        </label>
                        <div className="flex gap-2">
                            <input aria-label={tr("مبلغ المزايدة")} data-testid="auction-bid-amount" type="number" inputMode="numeric" min={minRequired} value={amount} onChange={(e) => { amountTouchedRef.current = true; setAmount(e.target.value); }} placeholder={`${minRequired}`} className="flex-1 min-w-0 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-3 text-base font-bold text-[var(--text)] outline-none focus:border-[var(--primary)] font-latin" />
                            <button type="submit" data-testid="auction-bid-submit" disabled={busy || !amount} className="shrink-0 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] px-5 rounded-xl font-arabic font-bold text-sm disabled:opacity-50 flex items-center gap-2">
                                <Gavel className="w-4 h-4" /> {busy ? tr("جاري الإيداع...") : tr("زايد الآن")}
                            </button>
                        </div>
                    </form>
                    {buyNow > 0 && topAmount < buyNow && (
                        <button type="button" data-testid="auction-buy-now" onClick={submitBuyNow} disabled={busy} className="w-full mt-2 bg-[var(--accent)] hover:opacity-95 text-[var(--on-lime)] py-3 rounded-xl font-arabic font-bold text-sm disabled:opacity-50 flex items-center justify-center gap-2">
                            <Zap className="w-4 h-4" /> {tr("اشتر الآن")} — {fmt(buyNow)} {currency}
                        </button>
                    )}
                </>
            )}
            {!isOwner && (
                <div className="mt-3">
                    <button type="button" data-testid="auction-report-toggle" onClick={() => (user ? setShowReport((v) => !v) : onLogin?.("", "report"))} className="text-xs font-arabic font-bold text-[var(--text-muted)] inline-flex items-center gap-1">
                        <Flag className="w-4 h-4" /> {tr("الإبلاغ عن الإعلان")}
                    </button>
                    {showReport && (
                        <div className="mt-2 space-y-2 rounded-2xl bg-[var(--surface-elevated)] p-3" data-testid="auction-report-dialog">
                            <div data-testid="report-context-snapshot" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
                                <p className="text-xs font-arabic font-bold text-[var(--text)]">{tr("لقطة السياق التي ستُرفق بالبلاغ")}</p>
                                {listing.title ? <p className="text-xs font-arabic-body text-[var(--text-muted)] mt-1">{String(listing.title).slice(0, 500)}</p> : null}
                                <p className="text-[12px] font-arabic-body text-[var(--text-muted)] mt-1">{tr("سيحفظ النظام نسخة من المحتوى المُبلَّغ عنه وقت الإرسال ليراها المراجع، حتى لو حُذف أو عُدّل لاحقًا.")}</p>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                                {REPORT_REASONS.map((key) => { const label = tr(REPORT_REASON_LABELS[key]); return (
                                    <button key={key} type="button" data-testid={`auction-report-reason-${key}`} aria-pressed={reportReason === key} onClick={() => setReportReason(key)} className={`px-3 py-1.5 rounded-full text-xs font-arabic font-bold border ${reportReason === key ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "border-[var(--border)] text-[var(--text)]"}`}>
                                        {label}
                                    </button>
                                ); })}
                            </div>
                            <textarea aria-label={tr("تفاصيل")} data-testid="auction-report-details" value={reportDetails} onChange={(e) => setReportDetails(e.target.value.slice(0, 1000))} placeholder={`${tr("تفاصيل")} (${tr("اختياري")})`} rows={2} className="w-full bg-[var(--surface)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                            <div className="flex gap-2">
                                <button type="button" data-testid="auction-report-submit" onClick={submitReport} disabled={busy} className="flex-1 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] py-2.5 rounded-xl font-arabic font-bold text-sm disabled:opacity-50">
                                    {busy ? tr("جاري الإرسال...") : tr("إرسال البلاغ")}
                                </button>
                                <button type="button" data-testid="report-cancel-btn" onClick={() => { setShowReport(false); setReportDetails(""); }} disabled={busy} className="rounded-xl px-4 py-2.5 font-arabic font-bold text-sm border border-[var(--border)] text-[var(--text)] disabled:opacity-50">
                                    {tr("إلغاء")}
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            )}
            {err && <div data-testid="auction-error" className="text-xs text-[var(--danger)] font-arabic-body mt-2">{err}</div>}
            {notice && <div data-testid="auction-notice" className="text-xs text-[var(--success)] font-arabic font-bold mt-2">{notice}</div>}
            {convoId && (
                <a data-testid="auction-open-conversation" href={`/chat?convo=${encodeURIComponent(convoId)}&listing=${encodeURIComponent(listing.id)}`} className="mt-2 flex items-center justify-center gap-2 w-full bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] py-3 rounded-xl font-arabic font-bold text-sm">
                    {tr("فتح المحادثة مع البائع")}
                </a>
            )}

            {bids.length > 0 && (
                <div className="mt-4">
                    <div className="text-xs font-arabic font-bold text-[var(--text)] mb-2">{tr("تاريخ المزايدات")}</div>
                    <div className="max-h-48 overflow-y-auto space-y-1.5">
                        {bids.map((b, i) => (
                            <div key={b.id || i} className={`flex items-center justify-between rounded-lg px-3 py-2 ${i === 0 ? "bg-[var(--primary)]/10 border border-[var(--primary)]/30" : "bg-[var(--surface-elevated)]"}`}>
                                <div className="font-arabic-body text-xs text-[var(--text)]">
                                    {b.bidder_name || tr("مستخدم")} {b.verified && <BadgeCheck className="w-4 h-4 inline-block align-[-2px] text-[var(--primary-text)]" />}
                                    {i === 0 && <span className="text-[var(--primary-text)] font-bold"> {tr("(الأعلى)")}</span>}
                                    {b.kind === "buy_now" && <span className="text-[var(--accent-text)] font-bold"> <Zap className="w-4 h-4 inline-block align-[-2px]" /> {tr("شراء فوري")}</span>}
                                </div>
                                <div className="font-latin font-bold text-sm text-[var(--text)]">{fmt(b.amount)} <span className="text-[12px] font-arabic">{currency}</span></div>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}

function AuctionCountdown({ iso, ended }) {
    const [remaining, setRemaining] = useState(() => Math.max(0, new Date(iso || 0).getTime() - Date.now()));
    useEffect(() => {
        if (!iso) return undefined;
        const tick = () => setRemaining(Math.max(0, new Date(iso).getTime() - Date.now()));
        tick();
        const timer = window.setInterval(tick, 1000);
        return () => window.clearInterval(timer);
    }, [iso]);
    if (ended) return null;
    if (!iso) return null;
    const totalSeconds = Math.floor(remaining / 1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return (
        <div data-testid="auction-countdown" className={`flex items-center gap-1 text-xs font-arabic-body justify-end ${remaining && remaining < 3600e3 ? "text-[var(--danger)] font-bold" : "text-[var(--text-muted)]"}`}>
            <Clock className="w-4 h-4" />
            {remaining ? `${tr("متبقي")} ${days} ${tr("ي")} ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}` : tr("انتهى المزاد")}
        </div>
    );
}
