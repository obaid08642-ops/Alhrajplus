import { useEffect, useState } from "react";
import { Gavel, Clock, Users, Zap, ShieldCheck, ShieldAlert, Wifi, WifiOff, BadgeCheck } from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { tr, useI18n } from "@/contexts/I18nContext";
import { useAuctionLive } from "@/hooks/useAuctionLive";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

/**
 * Auction inside the listing detail page (Phase 4 slice 4D-4): current
 * bid, countdown, bidders/history, reserve-met indicator (the reserve
 * price itself never leaves the server), buy-now, and inline bidding —
 * no trip to the auctions page. Live via the existing WebSocket;
 * REST history refreshes on every live event. Legacy auctions-category
 * listings render identically (server auction_state covers both).
 */
export default function AuctionPanel({ listing, user, isOwner, onLogin }) {
    const { lang } = useI18n();
    const state = listing.auction_state || {};
    const live = useAuctionLive(listing.id, listing.country_code);
    const [bids, setBids] = useState([]);
    const [amount, setAmount] = useState("");
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState("");
    const [notice, setNotice] = useState("");
    const [endedLocal, setEndedLocal] = useState(false);

    const currency = listing.currency || "ر.س"; // i18n-data: source key rendered via tr()/t() or test fixture
    const starting = Number(state.starting_bid ?? listing.price ?? 0) || 0;
    const topAmount = Number(
        live.topBid?.amount ?? bids[0]?.amount ?? state.current_bid ?? 0) || 0;
    const current = topAmount || starting;
    const bidCount = live.bidCount || state.bid_count || bids.length;
    const minIncrement = Number(state.min_increment) || 1;
    const minRequired = current + minIncrement;
    const buyNow = Number(state.buy_now_price) || 0;
    const endAt = live.auctionEndAt || state.auction_end_at
        || listing.auction_end_at || listing.custom_fields?.end_time;
    const ended = endedLocal || state.ended || live.status === "ended"
        || listing.status === "ended"
        || (endAt && new Date(endAt).getTime() <= Date.now());
    const reserveMet = state.has_reserve
        ? (live.reserveMet ?? state.reserve_met ?? false)
        : null;
    const fmt = (n) => Number(n).toLocaleString(lang === "ar" ? "ar-SA" : "en-US");

    useEffect(() => {
        let cancelled = false;
        api.get(`/auctions/${listing.id}/bids`)
            .then(({ data }) => { if (!cancelled) setBids(Array.isArray(data) ? data : []); })
            .catch(() => { if (!cancelled) setBids([]); });
        return () => { cancelled = true; };
    }, [listing.id, live.lastEventAt]);

    const submitBid = async (e) => {
        e.preventDefault();
        if (!user) { onLogin?.(); return; }
        const val = parseFloat(amount);
        if (!Number.isFinite(val) || val < minRequired) {
            setErr(`${tr("الحد الأدنى للمزايدة")}: ${fmt(minRequired)} (${tr("زيادة لا تقل عن")} ${fmt(minIncrement)})`);
            return;
        }
        setErr(""); setNotice(""); setBusy(true);
        try {
            await api.post(`/auctions/${listing.id}/bid`, { amount: val });
            setAmount("");
            setNotice(tr("تم إيداع مزايدتك — أنت الأعلى الآن"));
        } catch (e2) {
            setErr(formatApiError(e2.response?.data?.detail) || tr("تعذر إيداع المزايدة"));
        } finally { setBusy(false); }
    };

    const submitBuyNow = async () => {
        if (!user) { onLogin?.(); return; }
        if (!await confirmDialog(`${tr("شراء فوري بسعر")} ${fmt(buyNow)} ${currency}؟ ${tr("سيُنهي هذا المزاد فورًا وتتفق مع البائع على الدفع مباشرة.")}`)) return;
        setErr(""); setNotice(""); setBusy(true);
        try {
            await api.post(`/auctions/${listing.id}/buy-now`);
            setEndedLocal(true);
            setNotice(tr("مبروك! اشتريت بسعر الشراء الفوري — تواصل مع البائع لإتمام البيع مباشرة"));
        } catch (e2) {
            setErr(formatApiError(e2.response?.data?.detail) || tr("تعذر الشراء الفوري"));
        } finally { setBusy(false); }
    };

    return (
        <div id="auction-panel" data-testid="auction-panel" className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--accent)]/40">
            <div className="flex items-center justify-between mb-3">
                <h2 className="font-arabic font-black text-lg text-[var(--text)] flex items-center gap-2">
                    <Gavel className="w-5 h-5 text-[var(--accent)]" /> {tr("المزاد")}
                </h2>
                {!ended && (
                    <span data-testid="auction-live-status" className={`inline-flex items-center gap-1 text-[10px] font-arabic font-bold px-2 py-1 rounded-full ${live.connected ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" : "bg-amber-500/15 text-amber-700 dark:text-amber-400"}`}>
                        {live.connected ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
                        {live.connected ? tr("مباشر") : tr("جاري الاتصال")}
                    </span>
                )}
            </div>

            <div className="bg-[var(--surface-elevated)] rounded-2xl p-4 flex flex-wrap items-end justify-between gap-3 mb-3">
                <div>
                    <div className="text-[11px] text-[var(--text-muted)] font-arabic-body">
                        {ended ? tr("السعر النهائي") : topAmount ? tr("أعلى مزايدة") : tr("السعر الابتدائي")}
                    </div>
                    <div data-testid="auction-current-bid" className="font-latin font-black text-3xl text-[var(--accent)]">
                        {fmt(current)} <span className="text-xs font-arabic">{currency}</span>
                    </div>
                    {starting > 0 && topAmount > 0 && (
                        <div className="text-[11px] text-[var(--text-muted)] font-arabic-body">{tr("بدأ من")} {fmt(starting)} {currency}</div>
                    )}
                </div>
                <div className="text-end space-y-1">
                    <div data-testid="auction-bid-count" className="flex items-center gap-1 text-sm font-arabic font-bold text-[var(--text)] justify-end">
                        <Users className="w-4 h-4" /> {bidCount} {tr("مزايدة")}
                    </div>
                    <AuctionCountdown iso={endAt} ended={ended} />
                </div>
            </div>

            {state.has_reserve && !ended && (
                <div data-testid="auction-reserve" className={`flex items-center gap-1.5 text-xs font-arabic font-bold mb-3 ${reserveMet ? "text-emerald-600" : "text-amber-600"}`}>
                    {reserveMet ? <ShieldCheck className="w-4 h-4" /> : <ShieldAlert className="w-4 h-4" />}
                    {reserveMet ? tr("تم بلوغ السعر الاحتياطي") : tr("لم يُبلغ السعر الاحتياطي بعد")}
                </div>
            )}

            {ended ? (
                <div data-testid="auction-ended" className="rounded-2xl bg-slate-700/10 border border-slate-400/30 px-4 py-3 text-center font-arabic font-black text-[var(--text)]">
                    {tr("انتهى المزاد")}
                    {topAmount > 0 && <span className="font-arabic-body font-bold text-[var(--text-muted)]"> — {tr("أعلى مزايدة")} {fmt(topAmount)} {currency}</span>}
                </div>
            ) : isOwner ? (
                <div className="text-xs font-arabic-body text-[var(--text-muted)] text-center py-1">
                    {tr("هذا مزادك — تابع المزايدات هنا مباشرة")}
                </div>
            ) : (
                <>
                    <form onSubmit={submitBid} className="space-y-2">
                        <label className="block text-xs font-arabic font-bold text-[var(--text)]">
                            {tr("مبلغ المزايدة")} <span className="text-[var(--text-muted)] font-arabic-body">({tr("الحد الأدنى")}: {fmt(minRequired)} {currency})</span>
                        </label>
                        <div className="flex gap-2">
                            <input aria-label={tr("مبلغ المزايدة")} data-testid="auction-bid-amount" type="number" min={minRequired} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={`${minRequired}`} className="flex-1 min-w-0 bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-3 text-base font-bold text-[var(--text)] outline-none focus:border-[var(--primary)] font-latin" />
                            <button data-testid="auction-bid-submit" disabled={busy || !amount} className="shrink-0 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[var(--primary-fg)] px-5 rounded-xl font-arabic font-black text-sm disabled:opacity-50 flex items-center gap-2">
                                <Gavel className="w-4 h-4" /> {busy ? tr("جاري الإيداع...") : tr("زايد الآن")}
                            </button>
                        </div>
                    </form>
                    {buyNow > 0 && topAmount < buyNow && (
                        <button data-testid="auction-buy-now" onClick={submitBuyNow} disabled={busy} className="w-full mt-2 bg-[var(--accent)] hover:opacity-95 text-white py-3 rounded-xl font-arabic font-black text-sm disabled:opacity-50 flex items-center justify-center gap-2">
                            <Zap className="w-4 h-4" /> {tr("اشتر الآن")} — {fmt(buyNow)} {currency}
                        </button>
                    )}
                </>
            )}
            {err && <div data-testid="auction-error" className="text-xs text-red-600 font-arabic-body mt-2">{err}</div>}
            {notice && <div data-testid="auction-notice" className="text-xs text-emerald-600 font-arabic font-bold mt-2">{notice}</div>}

            {bids.length > 0 && (
                <div className="mt-4">
                    <div className="text-xs font-arabic font-bold text-[var(--text)] mb-2">{tr("تاريخ المزايدات")}</div>
                    <div className="max-h-48 overflow-y-auto space-y-1.5">
                        {bids.map((b, i) => (
                            <div key={b.id || i} className={`flex items-center justify-between rounded-lg px-3 py-2 ${i === 0 ? "bg-[var(--primary)]/10 border border-[var(--primary)]/30" : "bg-[var(--surface-elevated)]"}`}>
                                <div className="font-arabic-body text-xs text-[var(--text)]">
                                    {b.bidder_name || tr("مستخدم")} {b.verified && <BadgeCheck className="w-3.5 h-3.5 inline-block align-[-2px] text-[var(--primary)]" />}
                                    {i === 0 && <span className="text-[var(--primary)] font-bold"> {tr("(الأعلى)")}</span>}
                                    {b.kind === "buy_now" && <span className="text-[var(--accent)] font-bold"> <Zap className="w-3.5 h-3.5 inline-block align-[-2px]" /> {tr("شراء فوري")}</span>}
                                </div>
                                <div className="font-latin font-bold text-sm text-[var(--text)]">{fmt(b.amount)} <span className="text-[10px] font-arabic">{currency}</span></div>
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
        <div data-testid="auction-countdown" className={`flex items-center gap-1 text-xs font-arabic-body justify-end ${remaining && remaining < 3600e3 ? "text-red-600 font-bold" : "text-[var(--text-muted)]"}`}>
            <Clock className="w-3.5 h-3.5" />
            {remaining ? `${tr("متبقي")} ${days} ${tr("ي")} ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}` : tr("انتهى المزاد")}
        </div>
    );
}
