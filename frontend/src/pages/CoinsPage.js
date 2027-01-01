import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Coins as CoinsIcon, Copy, Gift, Loader2, Sparkles,
  TrendingDown, TrendingUp, Users,
} from "lucide-react";
import { toast } from "sonner";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { tr, useI18n } from "@/contexts/I18nContext";
import {
  fill, inviteLink, normalizeCoinsMe, normalizeEconomyConfig,
  normalizeLedger, normalizeReferral, purposeLabelKey,
} from "@/lib/earnedCoins";
import AnimatedNumber, { animatedNumberLocales } from "@/components/ui/AnimatedNumber";
import SessionUnknownCard from "@/components/account/SessionUnknownCard";

// Earned-only coins + referral page (NOT a wallet): balance, ledger,
// invite link/code, referral counts and the exact server-defined
// reward. Coins are earned only by inviting others and spent only on
// upgrading the owner's own listings — no purchase/top-up/payment UI.
export default function CoinsPage() {
  const { user, sessionState } = useAuth();
  const { lang } = useI18n();
  const locale = { ar: "ar-SA", en: "en-US", fr: "fr-FR", ur: "ur-PK", hi: "hi-IN", bn: "bn-BD" }[lang] || "en-US";
  const num = (v) => Number(v || 0).toLocaleString(locale);
  const dateTime = (iso) => (iso
    ? new Date(iso).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }) : "");

  const [coins, setCoins] = useState(null);
  const [referral, setReferral] = useState(null);
  const [ledger, setLedger] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    if (!user) return;
    const seq = ++seqRef.current;
    setLoading(true);
    setLoadError(false);
    const [coinsRes, referralRes, ledgerRes] = await Promise.allSettled([
      api.get("/coins/me"),
      api.get("/referral/me"),
      api.get("/coins/ledger", { params: { limit: 100 } }),
    ]);
    if (seq !== seqRef.current) return;
    let normalized = coinsRes.status === "fulfilled"
      ? normalizeCoinsMe(coinsRes.value?.data) : null;
    const ref = referralRes.status === "fulfilled"
      ? normalizeReferral(referralRes.value?.data) : null;
    // Reward amounts: coins/me first, then referral/me, then the
    // old-main economy config — always a server number, never invented.
    if (normalized && normalized.rewardCoins === null && ref?.rewardCoins != null) {
      normalized = { ...normalized, rewardCoins: ref.rewardCoins,
        inviteeRewardCoins: normalized.inviteeRewardCoins ?? ref.inviteeRewardCoins };
    }
    if (normalized && normalized.rewardCoins === null) {
      try {
        const cfg = normalizeEconomyConfig((await api.get("/economy/config")).data);
        if (seq !== seqRef.current) return;
        normalized = { ...normalized,
          rewardCoins: cfg.rewardCoins,
          inviteeRewardCoins: normalized.inviteeRewardCoins ?? cfg.inviteeRewardCoins,
          packages: normalized.packages.length ? normalized.packages : cfg.packages };
      } catch (_) { /* reward stays unknown: shown as —, not invented */ }
    }
    setCoins(normalized);
    setReferral(ref);
    setLedger(ledgerRes.status === "fulfilled"
      ? normalizeLedger(ledgerRes.value?.data) : null);
    setLoadError(!normalized && !ref);
    setLoading(false);
  }, [user]);

  useEffect(() => { load(); }, [load]);

  // Tri-state session: checking/unknown is NOT a guest. Rendering the
  // sign-in invitation while /auth/me is still resolving (or failed
  // offline) flashes guest UI at signed-in users.
  if (!user && sessionState === "unknown") return <SessionUnknownCard />;
  if (!user && sessionState === "checking") {
    return (
      <div className="max-w-md mx-auto px-4 py-10 text-center" data-testid="coins-session-loading"
        role="status" aria-label={tr("جاري التحميل...")}>
        <Loader2 className="w-10 h-10 mx-auto animate-spin text-[var(--text-muted)]" />
      </div>
    );
  }
  if (!user) {
    return (
      <div className="max-w-md mx-auto px-4 py-10 text-center" data-testid="coins-guest">
        <CoinsIcon className="w-12 h-12 mx-auto mb-3 text-[var(--text-muted)]" />
        <p className="font-arabic-body text-[var(--text-muted)] mb-4">{tr("سجّل دخولك لعرض عملاتك المكتسبة ودعواتك")}</p>
        <Link to={`/login?returnTo=${encodeURIComponent("/coins")}`} data-testid="coins-guest-login-btn" className="inline-flex min-h-[48px] items-center bg-[var(--primary)] text-[var(--primary-fg)] px-6 rounded-full font-arabic font-bold text-sm">{tr("تسجيل الدخول")}</Link>
      </div>
    );
  }

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const link = inviteLink(referral, origin);
  const copyLink = async () => {
    try {
      if (!link || !navigator.clipboard?.writeText) throw new Error("unavailable");
      await navigator.clipboard.writeText(link);
      toast.success(tr("تم نسخ رابط الدعوة"));
    } catch (_) {
      toast.error(tr("تعذر نسخ رابط الدعوة"));
    }
  };

  return (
    <div className="max-w-3xl mx-auto px-3 sm:px-6 py-4 pb-24" data-testid="coins-page">
      <h1 className="font-arabic font-black text-xl text-[var(--text)] mb-1">{tr("العملات المكتسبة والدعوات")}</h1>
      <p className="text-xs leading-5 text-[var(--text-muted)] font-arabic-body mb-5">{tr("عملات مكتسبة فقط بالإحالة والدعوة — لا شراء ولا شحن ولا محفظة نقدية.")}</p>

      {loadError && (
        <div role="alert" data-testid="coins-load-error" className="bg-[var(--surface)] border border-[var(--danger)] rounded-2xl p-4 mb-5 flex items-center gap-3">
          <p className="flex-1 font-arabic-body text-sm text-[var(--text)]">{tr("تعذر تحميل بيانات العملات والدعوات. حاول مرة أخرى.")}</p>
          <button type="button" onClick={load} className="inline-flex min-h-[44px] items-center bg-[var(--primary)] text-[var(--primary-fg)] px-5 rounded-full font-arabic font-bold text-sm shrink-0">{tr("إعادة المحاولة")}</button>
        </div>
      )}

      <section className="bg-[var(--primary)]     rounded-3xl p-6 border border-[var(--warning)]/50 mb-5" data-testid="coins-balance-card">
        <div className="flex items-center gap-2 mb-2">
          <CoinsIcon className="w-5 h-5 text-[var(--primary-fg)]" aria-hidden="true" />
          <span className="font-arabic-body text-sm text-[var(--text)]">{tr("رصيد العملات المكتسبة")}</span>
        </div>
        <div className="font-latin font-black text-4xl sm:text-5xl mb-1 tabular-nums text-[var(--primary-fg)]" data-testid="coins-balance">
          {loading ? "—" : coins?.balance != null ? (
            <AnimatedNumber value={coins.balance} eager animateFrom={0}
              locales={animatedNumberLocales(lang)} />
          ) : "—"}
        </div>
        {coins?.expiringSoonAmount > 0 && coins.expiringSoonAt && (
          <p className="text-xs leading-5 font-arabic-body text-[var(--primary-fg)]" data-testid="coins-expiring-soon">
            {fill(tr("ينتهي التمييز في {date}"), { date: dateTime(coins.expiringSoonAt) })}
          </p>
        )}
        <Link to="/my-listings" data-testid="coins-upgrade-link" className="inline-flex min-h-[44px] items-center gap-1.5 mt-3 bg-[var(--warning)] text-[var(--on-warning)] px-5 rounded-full font-arabic font-bold text-sm">
          <Sparkles className="w-4 h-4" />{tr("ترقية الإعلان بالعملات المكتسبة")}
        </Link>
      </section>

      <section className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] p-5 mb-5" data-testid="referral-card">
        <div className="flex items-center gap-2 mb-3">
          <Gift className="w-5 h-5 text-[var(--primary-text)]" />
          <h2 className="font-arabic font-black text-base text-[var(--text)]">{tr("رابط الدعوة")}</h2>
        </div>
        <ul className="space-y-1.5 text-sm font-arabic-body text-[var(--text)] mb-4">
          <li className="flex gap-2"><Users className="w-4 h-4 mt-0.5 shrink-0 text-[var(--primary-text)]" />
            <span data-testid="referral-reward">
              {coins?.rewardCoins != null
                ? fill(tr("مكافأة الدعوة المؤهلة: {n} عملة لك"), { n: num(coins.rewardCoins) })
                : "—"}
              {coins?.inviteeRewardCoins > 0 && (
                <> · {fill(tr("ومكافأة صديقك: {n} عملة"), { n: num(coins.inviteeRewardCoins) })}</>
              )}
            </span>
          </li>
          <li data-testid="referral-counts">
            {tr("عدد الإحالات")}: <span className="font-latin font-bold tabular-nums">{referral ? <AnimatedNumber value={referral.invitedCount} eager locales={animatedNumberLocales(lang)} /> : "—"}</span>
            {referral?.qualifiedCount != null && (
              <> · {tr("إحالات مؤهلة")}: <span className="font-latin font-bold tabular-nums"><AnimatedNumber value={referral.qualifiedCount} eager locales={animatedNumberLocales(lang)} /></span></>
            )}
          </li>
        </ul>
        {referral?.code && (
          <div className="flex items-center gap-2 mb-2">
            <span className="text-xs font-arabic-body text-[var(--text-muted)]">{tr("كود الدعوة")}</span>
            <span className="font-mono font-bold text-sm text-[var(--primary-text)]" data-testid="referral-code">{referral.code}</span>
          </div>
        )}
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0 min-h-[44px] flex items-center bg-[var(--surface-elevated)] rounded-xl px-3 border border-[var(--border)] truncate font-latin text-xs text-[var(--text)]" data-testid="referral-link" dir="ltr">
            {link || "—"}
          </div>
          <button type="button" data-testid="copy-referral-link-btn" onClick={copyLink} disabled={!link}
            className="min-h-[44px] bg-[var(--primary)] text-[var(--primary-fg)] rounded-xl px-4 font-arabic font-bold text-xs flex items-center gap-1.5 shrink-0 disabled:opacity-50">
            <Copy className="w-4 h-4" />{tr("نسخ رابط الدعوة")}
          </button>
        </div>
      </section>

      <section className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden" data-testid="coins-ledger">
        <div className="px-4 py-3 border-b border-[var(--border)]">
          <div className="font-arabic font-bold text-sm text-[var(--text)]">{tr("سجل العملات المكتسبة")}</div>
        </div>
        {loading ? (
          <div className="p-6 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-[var(--text-muted)]" /></div>
        ) : !ledger ? (
          <div className="p-7 text-center font-arabic-body text-xs text-[var(--text-muted)]">{tr("تعذر تحميل بيانات العملات والدعوات. حاول مرة أخرى.")}</div>
        ) : ledger.length === 0 ? (
          <div className="p-7 text-center font-arabic-body text-xs text-[var(--text-muted)]">{tr("لا توجد حركات بعد")}</div>
        ) : (
          <div className="divide-y divide-[var(--border)]">
            {ledger.map((tx) => {
              const positive = tx.amount > 0;
              return (
                <div key={tx.id} className="px-4 py-3 flex items-center gap-3" data-testid={`coins-tx-${tx.id}`}>
                  <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${positive ? "bg-[var(--success)]/15 text-[var(--success)]" : "bg-[var(--danger)]/15 text-[var(--danger)]"}`}>
                    {positive ? <TrendingUp className="w-4 h-4" /> : <TrendingDown className="w-4 h-4" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{tr(purposeLabelKey(tx))}</div>
                    <div className="font-arabic-body text-[12px] text-[var(--text-muted)]">{dateTime(tx.createdAt)}</div>
                  </div>
                  <div className={`font-latin font-black text-base tabular-nums ${positive ? "text-[var(--success)]" : "text-[var(--danger)]"}`}>
                    {positive ? "+" : ""}{num(tx.amount)}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
