import { useEffect, useState } from "react";
import { Wallet, TrendingUp, TrendingDown, Gift, Sparkles, Loader2, Coins as CoinsIcon, ShieldCheck } from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n, tr } from "@/contexts/I18nContext";
import { Link } from "react-router-dom";

const emptyCoins = { balance: 0, ledger: [] };

export default function WalletPage() {
    const { user } = useAuth();
    const { lang } = useI18n();
    const locale = ({ ar: "ar-SA", en: "en-US", fr: "fr-FR", ur: "ur-PK", hi: "hi-IN", bn: "bn-BD" })[lang] || "en-US";
    // null = "not loaded yet / failed to load". A failed request must NEVER be
    // rendered as a real zero balance (audit P0): balances stay unknown until
    // the API actually returns them.
    // Points-only page (owner decision): the platform holds no money, ever.
    // The only balance is Coins — virtual rewards spent on promotion.
    const [coins, setCoins] = useState(null);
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
    const hasWelcomeCoins = (coins?.ledger || []).some((tx) => tx.type === "welcome_bonus" || tx.idempotency_key === "welcome_coins_v1");
    const claimWelcomeCoins = async () => {
        setClaiming(true);
        setMsg("");
        try {
            const { data } = await api.post("/coins/claim-welcome-bonus");
            setMsg(`${tr("تم استلام مكافأة الـCoins")} +${Number(data.amount || 0).toLocaleString(locale)} Coins`);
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

    return (
        <div className="max-w-3xl mx-auto px-3 sm:px-6 py-4 pb-24" data-testid="wallet-page">
            <section className="bg-gradient-to-br from-amber-50 to-yellow-50 dark:from-amber-900/25 dark:to-yellow-900/15 rounded-3xl p-6 border border-amber-300/50 relative overflow-hidden mb-5" data-testid="coins-wallet-card">
                <div className="flex items-center gap-2 mb-2"><CoinsIcon className="w-5 h-5 text-amber-700 dark:text-amber-300" /><span className="font-arabic-body text-sm text-[var(--text)]">{tr("رصيد Coins")}</span></div>
                <div className="font-latin font-black text-4xl sm:text-5xl mb-1 tabular-nums text-amber-700 dark:text-amber-300" data-testid="coins-balance">{coins ? Number(coins.balance || 0).toLocaleString(locale) : "—"}</div>
                <p className="text-xs leading-5 text-[var(--text-muted)] font-arabic-body">{tr("Coins مكافآت افتراضية داخل المنصة وليست ريالاً سعودياً، وتُستخدم للترويج فقط وفق الشروط المتاحة.")}</p>
            </section>

            {loadError && (
                <div role="alert" data-testid="wallet-load-error" className="bg-[var(--surface)] border border-[var(--danger,#EF4444)] rounded-2xl p-4 mb-5 flex items-center gap-3">
                    <p className="flex-1 font-arabic-body text-sm text-[var(--text)]">{tr("تعذر تحميل رصيدك حالياً. رصيدك الحقيقي لم يتغير — حاول مرة أخرى.")}</p>
                    <button onClick={load} className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-full font-arabic font-bold text-sm shrink-0">{tr("إعادة المحاولة")}</button>
                </div>
            )}
            {user.verified && !hasWelcomeCoins && (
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
                <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]"><Gift className="w-6 h-6 text-amber-600 mb-2" /><div className="font-arabic font-bold text-sm text-[var(--text)]">{tr("مكافأة الترحيب بالـCoins")}</div><div className="font-arabic-body text-xs text-[var(--text-muted)]">{tr("مكافأة افتراضية اختيارية بعد توثيق الحساب؛ لا تضيف أي رصيد نقدي.")}</div></div>
            </div>

            <section className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden" data-testid="coins-ledger">
                <div className="px-4 py-3 border-b border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">{tr("سجل Coins")}</div>
                {loading ? <div className="p-6 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-[var(--text-muted)]" /></div> : !coins ? <div className="p-7 text-center font-arabic-body text-xs text-[var(--text-muted)]">{tr("تعذر تحميل سجل Coins")}</div> : coins.ledger.length === 0 ? <div className="p-7 text-center font-arabic-body text-xs text-[var(--text-muted)]">{tr("لا توجد حركات Coins بعد")}</div> : <><div className="divide-y divide-[var(--border)]">{coins.ledger.map((tx) => <LedgerRow key={tx.id} tx={tx} locale={locale} />)}</div>{coins.ledger.length >= ledgerLimit && ledgerLimit < 200 && <div className="p-3 text-center border-t border-[var(--border)]"><button disabled={loadingMore} onClick={loadMoreLedger} className="bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2 rounded-full font-arabic font-bold text-xs disabled:opacity-50" data-testid="coins-ledger-more">{loadingMore ? tr("جاري التحميل...") : tr("عرض المزيد")}</button></div>}</>}
            </section>
        </div>
    );
}

function LedgerRow({ tx, locale }) {
    const positive = Number(tx.amount || 0) > 0;
    const description = tx.description || tx.purpose || tx.type || "—";
    return <div className="px-4 py-3 flex items-center gap-3" data-testid={`tx-${tx.id}`}>
        <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${positive ? "bg-emerald-500/15 text-emerald-600" : "bg-red-500/15 text-red-600"}`}>{positive ? <TrendingUp className="w-4 h-4" /> : <TrendingDown className="w-4 h-4" />}</div>
        <div className="flex-1 min-w-0"><div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{description}</div><div className="font-arabic-body text-[10px] text-[var(--text-muted)]">{tx.created_at ? new Date(tx.created_at).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }) : ""}</div></div>
        <div className={`font-latin font-black text-base tabular-nums ${positive ? "text-emerald-600" : "text-red-600"}`}>{positive ? "+" : ""}{Number(tx.amount || 0).toLocaleString(locale)}</div>
    </div>;
}
