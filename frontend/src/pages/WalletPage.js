import { useEffect, useState } from "react";
import { Wallet, TrendingUp, TrendingDown, Gift, Sparkles, Loader2, Coins as CoinsIcon, ShieldCheck, Clock, AlertTriangle, Users, Megaphone } from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n, tr } from "@/contexts/I18nContext";
import { Link } from "react-router-dom";
import { ECONOMY_FALLBACK, fill, levelProgress, pendingSummary, purposeLabelKey } from "@/lib/coinsEconomy";

const emptyCoins = { balance: 0, ledger: [] };

// Points-only wallet (owner decision): the platform holds no money and
// Coins are EARNED ONLY — publish approved listings, qualified invites,
// welcome on verification, share-opens. There is no buy/top-up surface
// anywhere; Coins are spent only on featuring a listing (1h/2h/24h).
export default function WalletPage() {
    const { user } = useAuth();
    const { lang } = useI18n();
    const locale = ({ ar: "ar-SA", en: "en-US", fr: "fr-FR", ur: "ur-PK", hi: "hi-IN", bn: "bn-BD" })[lang] || "en-US";
    const num = (v) => Number(v || 0).toLocaleString(locale);
    const date = (v) => v ? new Date(v).toLocaleDateString(locale, { dateStyle: "medium" }) : "";
    // null = "not loaded yet / failed to load". A failed request must NEVER be
    // rendered as a real zero balance (audit P0): balances stay unknown until
    // the API actually returns them.
    const [coins, setCoins] = useState(null);
    const [config, setConfig] = useState(ECONOMY_FALLBACK);
    const [loadError, setLoadError] = useState(false);
    const [loading, setLoading] = useState(true);
    const [claiming, setClaiming] = useState(false);
    const [msg, setMsg] = useState("");
    const [ledgerLimit, setLedgerLimit] = useState(50);
    const [loadingMore, setLoadingMore] = useState(false);

    const load = () => {
        if (!user) return;
        setLoading(true);
        setLoadError(false);
        api.get("/coins/me").then(({ data }) => {
            setCoins({ ...emptyCoins, ...data, ledger: Array.isArray(data?.ledger) ? data.ledger : [] });
        }).catch(() => setLoadError(true)).finally(() => setLoading(false));
        api.get("/economy/config").then(({ data }) => {
            if (data && typeof data === "object") setConfig({ ...ECONOMY_FALLBACK, ...data });
        }).catch(() => {});
    };

    useEffect(() => { load(); }, [user]); // eslint-disable-line react-hooks/exhaustive-deps

    const loadMoreLedger = async () => {
        const next = Math.min(200, ledgerLimit + 50);
        setLoadingMore(true);
        try {
            const { data } = await api.get("/coins/ledger", { params: { limit: next } });
            if (Array.isArray(data)) { setCoins((old) => ({ ...(old || emptyCoins), ledger: data })); setLedgerLimit(next); }
        } catch (_) { setMsg(tr("تعذر تحميل سجل Coins")); }
        finally { setLoadingMore(false); }
    };
    const hasWelcomeCoins = coins?.welcome_claimed === true || (coins?.ledger || []).some((tx) => tx.type === "welcome_bonus" || tx.purpose === "welcome_bonus" || tx.idempotency_key === "welcome_coins_v1");
    const claimWelcomeCoins = async () => {
        setClaiming(true);
        setMsg("");
        try {
            const { data } = await api.post("/coins/claim-welcome-bonus");
            setMsg(`${tr("تم استلام مكافأة الـCoins")} +${num(data.amount)} Coins`);
            setCoins((old) => ({ ...(old || emptyCoins), balance: data.balance }));
            load();
        } catch (e) {
            setMsg(formatApiError(e.response?.data?.detail) || tr("تعذر استلام مكافأة الـCoins"));
        } finally {
            setClaiming(false);
        }
    };

    if (!user) {
        return (
            <div className="max-w-md mx-auto px-4 py-10 text-center">
                <Wallet className="w-12 h-12 mx-auto mb-3 text-[var(--text-muted)]" />
                <p className="font-arabic-body text-[var(--text-muted)] mb-4">{tr("سجّل دخولك لعرض محفظتك")}</p>
                <Link to="/login" className="inline-block bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{tr("تسجيل الدخول")}</Link>
            </div>
        );
    }

    const progress = levelProgress(coins?.level_state ? { ...coins.level_state, level: coins.level } : null);
    const pending = pendingSummary(coins);
    const monthlyCap = Number(coins?.monthly_earn_cap ?? config.monthly_earn_cap);
    const monthlyEarned = Number(coins?.monthly_earned || 0);
    const monthlyPct = monthlyCap > 0 ? Math.min(100, Math.round(100 * monthlyEarned / monthlyCap)) : 0;
    const concurrentCurrent = Number(coins?.concurrent_featured_current || 0);
    const concurrentLimit = Number(coins?.concurrent_featured_limit || 1);
    const spendLocked = coins?.spend_gate && coins.spend_gate.allowed === false;
    const expiringSoon = Number(coins?.expiring_soon_amount || 0);
    const nextLevelText = progress.nextLevel === null ? tr("وصلت إلى أعلى مستوى")
        : progress.level === 1 ? fill(tr("للوصول إلى المستوى {level}: {n} إعلان معتمد إضافي أو {m} دعوة مؤهلة إضافية"), { level: progress.nextLevel, n: progress.needApproved, m: progress.needInvites })
        : progress.level === 2 ? fill(tr("للوصول إلى المستوى 3: {n} إعلان معتمد إضافي مع تقييم جيد وبدون بلاغات مفتوحة — أو {m} دعوة مؤهلة للوصول إلى المستوى 4"), { n: progress.needApproved, m: progress.needInvites })
        : fill(tr("للوصول إلى المستوى {level}: {m} دعوة مؤهلة إضافية"), { level: progress.nextLevel, m: progress.needInvites });

    return (
        <div className="max-w-3xl mx-auto px-3 sm:px-6 py-4 pb-24" data-testid="wallet-page">
            <section className="bg-gradient-to-br from-amber-50 to-yellow-50 dark:from-amber-900/25 dark:to-yellow-900/15 rounded-3xl p-6 border border-amber-300/50 relative overflow-hidden mb-5" data-testid="coins-wallet-card">
                <div className="flex items-center gap-2 mb-2"><CoinsIcon className="w-5 h-5 text-amber-700 dark:text-amber-300" /><span className="font-arabic-body text-sm text-[var(--text)]">{tr("رصيد Coins")}</span>
                    {coins && <span className="ms-auto rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 px-2.5 py-0.5 text-xs font-arabic font-bold" data-testid="coins-level-badge">{fill(tr("المستوى {level} من 4"), { level: progress.level })}</span>}
                </div>
                <div className="font-latin font-black text-4xl sm:text-5xl mb-1 tabular-nums text-amber-700 dark:text-amber-300" data-testid="coins-balance">{coins ? num(coins.balance) : "—"}</div>
                <p className="text-xs leading-5 text-[var(--text-muted)] font-arabic-body">{tr("Coins مكافآت افتراضية داخل المنصة وليست نقوداً، وتُستخدم لتمييز الإعلانات فقط.")}</p>
                <p className="text-xs leading-5 font-arabic font-bold text-[var(--text)] mt-1">{tr("Coins تُكسب فقط ولا تُشترى — النشر والتجديد مجانيان دائماً.")}</p>
                <p className="text-xs leading-5 text-[var(--text-muted)] font-arabic-body">{fill(tr("صلاحية Coins: {days} يوماً من تاريخ كسبها، وننبّهك قبل انتهائها."), { days: coins?.expiry_days ?? config.coins_expiry_days })}</p>
            </section>

            {loadError && (
                <div role="alert" data-testid="wallet-load-error" className="bg-[var(--surface)] border border-[var(--danger,#EF4444)] rounded-2xl p-4 mb-5 flex items-center gap-3">
                    <p className="flex-1 font-arabic-body text-sm text-[var(--text)]">{tr("تعذر تحميل رصيدك حالياً. رصيدك الحقيقي لم يتغير — حاول مرة أخرى.")}</p>
                    <button onClick={load} className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-full font-arabic font-bold text-sm shrink-0">{tr("إعادة المحاولة")}</button>
                </div>
            )}

            {coins && expiringSoon > 0 && (
                <div role="alert" data-testid="coins-expiring-soon" className="bg-amber-500/10 border border-amber-500/40 rounded-2xl p-4 mb-5 flex items-center gap-3">
                    <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                    <p className="flex-1 font-arabic-body text-sm text-[var(--text)]">{fill(tr("{amount} Coins تنتهي صلاحيتها في {date} — استخدمها في تمييز إعلان قبل انتهائها."), { amount: num(expiringSoon), date: date(coins.expiring_soon_earliest_at) })}</p>
                    <Link to="/my-listings" className="bg-amber-500 text-white px-4 py-2 rounded-full font-arabic font-bold text-sm shrink-0">{tr("عزّز إعلاناً")}</Link>
                </div>
            )}

            {coins && spendLocked && (
                <div data-testid="coins-spend-locked" className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 mb-5 flex items-center gap-3 text-sm font-arabic-body text-[var(--text-muted)]">
                    <ShieldCheck className="w-5 h-5 text-[var(--primary)] shrink-0" />
                    <span>{tr("صرف Coins مقفل حتى توثّق حسابك وتنشر إعلاناً معتمداً.")}</span>
                </div>
            )}

            {coins && (
                <section className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-5 mb-5" data-testid="coins-level-card">
                    <div className="flex items-center justify-between mb-2">
                        <h2 className="font-arabic font-black text-sm text-[var(--text)]">{tr("مستواك الحالي")}</h2>
                        <span className="font-arabic font-bold text-sm text-amber-700 dark:text-amber-300">{fill(tr("المستوى {level} من 4"), { level: progress.level })}</span>
                    </div>
                    <div className="h-2.5 rounded-full bg-[var(--surface-elevated)] overflow-hidden mb-2" role="progressbar" aria-valuenow={progress.percent} aria-valuemin={0} aria-valuemax={100}>
                        <div className="h-full bg-amber-500 rounded-full transition-all" style={{ width: `${progress.percent}%` }} />
                    </div>
                    <p className="text-xs font-arabic-body text-[var(--text-muted)]">{nextLevelText}</p>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-xs font-arabic-body text-[var(--text-muted)]">
                        <span>{fill(tr("إعلانات معتمدة: {n}"), { n: num(progress.approved) })}</span>
                        <span>{fill(tr("دعوات مؤهلة: {n}"), { n: num(progress.invites) })}</span>
                        {Number(coins.level_discount_pct) > 0 && <span className="text-emerald-600 font-bold">{fill(tr("خصم التمييز لمستواك: {pct}٪"), { pct: coins.level_discount_pct })}</span>}
                        <span data-testid="coins-concurrent">{fill(tr("إعلانات مميزة الآن: {current} من {limit} (حد مستواك)"), { current: num(concurrentCurrent), limit: num(concurrentLimit) })}</span>
                    </div>
                    {concurrentCurrent >= concurrentLimit && <p className="text-xs font-arabic-body text-amber-700 dark:text-amber-300 mt-2" data-testid="coins-concurrent-full">{tr("وصلت إلى حد الإعلانات المميزة المتزامنة لمستواك؛ انتظر انتهاء تمييز قائم أو ارفع مستواك.")}</p>}
                </section>
            )}

            {coins && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-5">
                    <section className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4" data-testid="coins-pending-card">
                        <div className="flex items-center gap-2 mb-1"><Clock className="w-4 h-4 text-[var(--primary)]" /><h2 className="font-arabic font-black text-sm text-[var(--text)]">{tr("Coins قيد الانتظار")}</h2></div>
                        {pending.total > 0 ? <>
                            <div className="font-latin font-black text-2xl tabular-nums text-[var(--text)]">{num(pending.total)}</div>
                            <p className="text-xs font-arabic-body text-[var(--text-muted)]">{tr("مكافآت قيد الانتظار لم تُضف إلى رصيدك بعد؛ تُضاف بعد انتهاء فترة الانتظار ما لم تُسترجع — كحذف الإعلان أو رفضه خلال فترة الاسترجاع — أو يؤجلها حد الكسب الشهري.")}</p>
                            {pending.earliestRelease && <p className="text-xs font-arabic-body text-[var(--text-muted)] mt-1">{fill(tr("أقرب موعد إضافة: {date}"), { date: date(pending.earliestRelease) })}</p>}
                        </> : <p className="text-xs font-arabic-body text-[var(--text-muted)]">{tr("لا توجد Coins قيد الانتظار حالياً")}</p>}
                    </section>
                    <section className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4" data-testid="coins-monthly-cap-card">
                        <h2 className="font-arabic font-black text-sm text-[var(--text)] mb-1">{tr("حد الكسب الشهري")}</h2>
                        <div className="h-2.5 rounded-full bg-[var(--surface-elevated)] overflow-hidden mb-2" role="progressbar" aria-valuenow={monthlyPct} aria-valuemin={0} aria-valuemax={100}>
                            <div className="h-full bg-[var(--primary)] rounded-full transition-all" style={{ width: `${monthlyPct}%` }} />
                        </div>
                        <p className="text-xs font-arabic-body text-[var(--text-muted)]">{fill(tr("كسبت هذا الشهر {earned} من {cap} Coins — المتبقي {remaining}"), { earned: num(monthlyEarned), cap: num(monthlyCap), remaining: num(coins.monthly_earn_remaining ?? Math.max(0, monthlyCap - monthlyEarned)) })}</p>
                    </section>
                </div>
            )}

            <section className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-5 mb-5" data-testid="coins-how-to-earn">
                <h2 className="font-arabic font-black text-sm text-[var(--text)] mb-3">{tr("كيف تكسب Coins؟")}</h2>
                <ul className="space-y-2.5 text-sm font-arabic-body text-[var(--text)]">
                    <li className="flex gap-2"><Megaphone className="w-4 h-4 mt-0.5 shrink-0 text-[var(--primary)]" /><span>{fill(tr("انشر إعلاناً: {n} Coins عن كل إعلان معتمد (حتى {cap} في اليوم)، تُضاف بعد {hours} ساعة."), { n: num(config.publish_coins), cap: num(config.publish_daily_cap), hours: num(config.publish_hold_hours) })}</span></li>
                    <li className="flex gap-2"><Users className="w-4 h-4 mt-0.5 shrink-0 text-[var(--primary)]" /><span>{fill(tr("ادعُ أصدقاءك: {n} Coins لك و{m} Coins لصديقك عند تأهّل الدعوة (حتى {cap} في الشهر)."), { n: num(config.referral_coins), m: num(config.referral_invitee_coins), cap: num(config.referral_monthly_cap) })}</span></li>
                    <li className="flex gap-2"><Gift className="w-4 h-4 mt-0.5 shrink-0 text-amber-600" /><span>{fill(tr("مكافأة ترحيب {n} Coins عند توثيق حسابك."), { n: num(config.welcome_coins) })}</span></li>
                    <li className="flex gap-2"><Sparkles className="w-4 h-4 mt-0.5 shrink-0 text-[var(--primary)]" /><span>{fill(tr("فتح روابط مشاركة إعلاناتك: {n} Coins حتى {cap} في اليوم."), { n: num(config.share_open_coins), cap: num(config.share_daily_cap) })}</span></li>
                </ul>
                <div className="flex flex-wrap gap-2 mt-4">
                    <Link to="/post" data-testid="wallet-post-cta" className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-full font-arabic font-bold text-sm">{tr("انشر إعلانك مجاناً")}</Link>
                    <Link to="/profile" data-testid="wallet-invite-cta" className="border border-[var(--border)] px-4 py-2 rounded-full font-arabic font-bold text-sm text-[var(--text)]">{tr("ادعُ أصدقاءك واكسب")}</Link>
                </div>
            </section>

            {user.verified && !hasWelcomeCoins && coins && (
                <section className="bg-[var(--surface)] border-2 border-dashed border-amber-400 rounded-2xl p-5 mb-5 flex items-center gap-3" data-testid="welcome-coins-card">
                    <div className="w-12 h-12 rounded-full bg-amber-400/15 flex items-center justify-center shrink-0"><Gift className="w-6 h-6 text-amber-600" /></div>
                    <div className="flex-1"><div className="font-arabic font-bold text-sm text-[var(--text)]">{tr("مكافأة الترحيب بالـCoins")}</div><div className="font-arabic-body text-xs text-[var(--text-muted)]">{tr("مكافأة افتراضية اختيارية بعد توثيق الحساب؛ لا تضيف أي رصيد نقدي.")}</div></div>
                    <button data-testid="claim-welcome-coins-btn" onClick={claimWelcomeCoins} disabled={claiming} className="bg-amber-400 hover:opacity-90 text-[var(--secondary)] px-4 py-2 rounded-full font-arabic font-bold text-sm shrink-0 disabled:opacity-50 flex items-center gap-1.5">
                        {claiming ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}{tr("استلم Coins")}
                    </button>
                </section>
            )}
            {!user.verified && <div className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-4 mb-5 flex items-center gap-3 text-sm font-arabic-body text-[var(--text-muted)]"><ShieldCheck className="w-5 h-5 text-[var(--primary)] shrink-0" />{tr("وثّق حسابك أولاً لإتاحة مكافأة الترحيب بالـCoins إن كانت مفعلة.")}</div>}
            {msg && <div role="status" className="text-center text-xs font-arabic-body text-[var(--text-muted)] mb-4">{msg}</div>}

            <div className="grid grid-cols-2 gap-3 mb-5">
                <Link to="/my-listings" data-testid="boost-listing-link" className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] hover:border-[var(--primary)] transition-colors"><Sparkles className="w-6 h-6 text-[var(--primary)] mb-2" /><div className="font-arabic font-bold text-sm text-[var(--text)]">{tr("عزّز إعلاناً")}</div><div className="font-arabic-body text-xs text-[var(--text-muted)]">{tr("يُخصم من رصيد Coins فقط")}</div></Link>
                <Link to="/refunds" className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] hover:border-[var(--primary)] transition-colors"><ShieldCheck className="w-6 h-6 text-amber-600 mb-2" /><div className="font-arabic font-bold text-sm text-[var(--text)]">{tr("سياسة الاسترداد ونقاط Coins")}</div><div className="font-arabic-body text-xs text-[var(--text-muted)]">{fill(tr("صلاحية Coins: {days} يوماً من تاريخ كسبها، وننبّهك قبل انتهائها."), { days: coins?.expiry_days ?? config.coins_expiry_days })}</div></Link>
            </div>

            <section className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden" data-testid="coins-ledger">
                <div className="px-4 py-3 border-b border-[var(--border)]">
                    <div className="font-arabic font-bold text-sm text-[var(--text)]">{tr("سجل Coins")}</div>
                    <div className="font-arabic-body text-[11px] text-[var(--text-muted)]">{tr("الحركات المُضافة إلى رصيدك والمخصومة منه")}</div>
                </div>
                {loading ? <div className="p-6 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-[var(--text-muted)]" /></div> : !coins ? <div className="p-7 text-center font-arabic-body text-xs text-[var(--text-muted)]">{tr("تعذر تحميل سجل Coins")}</div> : coins.ledger.length === 0 ? <div className="p-7 text-center font-arabic-body text-xs text-[var(--text-muted)]">{tr("لا توجد حركات Coins بعد")}</div> : <><div className="divide-y divide-[var(--border)]">{coins.ledger.map((tx) => <LedgerRow key={tx.id} tx={tx} locale={locale} />)}</div>{coins.ledger.length >= ledgerLimit && ledgerLimit < 200 && <div className="p-3 text-center border-t border-[var(--border)]"><button disabled={loadingMore} onClick={loadMoreLedger} className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2 rounded-full font-arabic font-bold text-xs disabled:opacity-50" data-testid="coins-ledger-more">{loadingMore ? tr("جاري التحميل...") : tr("عرض المزيد")}</button></div>}</>}
            </section>
        </div>
    );
}

function LedgerRow({ tx, locale }) {
    const positive = Number(tx.amount || 0) > 0;
    const labelKey = purposeLabelKey(tx);
    const description = labelKey ? tr(labelKey) : (tx.description || tx.purpose || tx.type || "—");
    return <div className="px-4 py-3 flex items-center gap-3" data-testid={`tx-${tx.id}`}>
        <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${positive ? "bg-emerald-500/15 text-emerald-600" : "bg-red-500/15 text-red-600"}`}>{positive ? <TrendingUp className="w-4 h-4" /> : <TrendingDown className="w-4 h-4" />}</div>
        <div className="flex-1 min-w-0"><div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{description}</div><div className="font-arabic-body text-[10px] text-[var(--text-muted)]">{tx.created_at ? new Date(tx.created_at).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }) : ""}{positive ? ` · ${tr("مُضافة إلى الرصيد")}` : ""}</div></div>
        <div className={`font-latin font-black text-base tabular-nums ${positive ? "text-emerald-600" : "text-red-600"}`}>{positive ? "+" : ""}{Number(tx.amount || 0).toLocaleString(locale)}</div>
    </div>;
}
