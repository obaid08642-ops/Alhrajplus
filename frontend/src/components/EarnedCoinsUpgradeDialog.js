import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Sparkles, Loader2, X } from "lucide-react";
import api from "@/lib/api";
import { tr, useI18n } from "@/contexts/I18nContext";
import {
  fill, featuredState, newIdempotencyKey, normalizeCoinsMe,
  normalizeEconomyConfig, normalizeSpendResult, spendPayload,
} from "@/lib/earnedCoins";
import useFocusTrap from "../hooks/useFocusTrap";
import AnimatedNumber, { animatedNumberLocales } from "@/components/ui/AnimatedNumber";

// Upgrade/featuring dialog paid ONLY with referral-earned coins:
// pick a server package, see cost + balance before/after + the exact
// feature end, then confirm. POST /coins/spend carries an idempotency
// key that is stable across retries of the same attempt (regenerated
// only when the chosen package changes), so a double-tap or a network
// retry can never double-charge. No buy/top-up path exists here; an
// insufficient balance points at inviting friends instead.
export default function EarnedCoinsUpgradeDialog({ listing, onClose, onDone }) {
  const trapRef = useFocusTrap(onClose);
  const { lang } = useI18n();
  const locale = { ar: "ar-SA", en: "en-US", fr: "fr-FR", ur: "ur-PK", hi: "hi-IN", bn: "bn-BD" }[lang] || "en-US";
  const num = (v) => Number(v || 0).toLocaleString(locale);
  const dateTime = (iso) => (iso
    ? new Date(iso).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }) : "");

  const [coins, setCoins] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [productId, setProductId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(null);
  const [quote, setQuote] = useState(null);
  const keyRef = useRef("");
  const busyRef = useRef(false);

  const current = featuredState(listing);
  const listingId = listing?.id;

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        if (listingId) {
          try {
            const q = (await api.get(`/listings/${encodeURIComponent(listingId)}/boost/quote`)).data;
            if (active && q && typeof q === "object") {
              setQuote({
                balance: Number.isFinite(Number(q.balance)) ? Number(q.balance) : null,
                isBoosted: q.is_boosted === true,
                boostedUntil: typeof q.boosted_until === "string" ? q.boosted_until : "",
              });
            }
          } catch (_) { /* quote is advisory; coins/me below is canonical */ }
        }
        const { data } = await api.get("/coins/me");
        let normalized = normalizeCoinsMe(data);
        if (normalized && !normalized.packages.length) {
          // Old-main fallback: packages/rewards live in economy config.
          try {
            const cfg = normalizeEconomyConfig((await api.get("/economy/config")).data);
            normalized = {
              ...normalized,
              packages: cfg.packages,
              rewardCoins: normalized.rewardCoins ?? cfg.rewardCoins,
              inviteeRewardCoins: normalized.inviteeRewardCoins ?? cfg.inviteeRewardCoins,
            };
          } catch (_) { /* packages stay empty: honest empty state */ }
        }
        if (!active) return;
        if (!normalized) { setLoadError(true); return; }
        setCoins(normalized);
        setProductId(normalized.packages[0]?.id || "");
      } catch (_) {
        if (active) setLoadError(true);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [listingId]);

  const product = coins?.packages.find((p) => p.id === productId) || null;
  const balance = coins?.balance ?? null;
  const insufficient = Boolean(product && balance !== null && balance < product.cost);
  const endsAt = product
    ? new Date(Date.now() + product.duration_hours * 3600 * 1000).toISOString() : "";

  const pick = (id) => {
    setProductId(id);
    keyRef.current = ""; // new package = new attempt = new key
    setError("");
  };

  const confirm = async () => {
    if (!product || insufficient || balance === null || busyRef.current) return;
    if (!keyRef.current) keyRef.current = newIdempotencyKey("coins_spend");
    const payload = spendPayload(listing?.id, product, keyRef.current);
    if (!payload) { setError(tr("تعذر إتمام الترقية. لم يُخصم شيء — حاول مرة أخرى.")); return; }
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const { data } = await api.post("/coins/spend", payload);
      const result = normalizeSpendResult(data, { cost: product.cost, productId: product.id });
      setDone(result);
      onDone?.(result);
    } catch (e) {
      const detail = e?.response?.data?.detail;
      setError(typeof detail === "string" && detail.trim()
        ? detail.slice(0, 300)
        : tr("تعذر إتمام الترقية. لم يُخصم شيء — حاول مرة أخرى."));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const durationLabel = (hours) => (hours === 1 ? tr("ساعة واحدة")
    : hours === 2 ? tr("ساعتان")
      : hours % 24 === 0 ? fill(tr("{n} يوم"), { n: hours / 24 })
        : fill(tr("{n} ساعة"), { n: hours }));

  // Balance lines roll when the package (or the spend) changes the
  // number, without breaking the translated {n} sentence shape.
  const animatedFill = (key, value, animateFrom) => {
    const parts = fill(tr(key), { n: "\u0001" }).split("\u0001");
    return (<>{parts[0]}<AnimatedNumber value={value} eager
      animateFrom={animateFrom}
      locales={animatedNumberLocales(lang)} />{parts[1] || ""}</>);
  };

  return (
    <div ref={trapRef} className="fixed inset-0 z-[80] bg-[var(--media-overlay)] flex items-end sm:items-center justify-center p-3" role="dialog" aria-modal="true" aria-label={tr("ترقية الإعلان بالعملات المكتسبة")} data-testid="earned-coins-upgrade-dialog">
      <div className="shaary-sheet-enter bg-[var(--surface)] rounded-t-3xl sm:rounded-3xl border border-[var(--border)] w-full max-w-md p-5 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center gap-2 mb-1">
          <Sparkles className="w-5 h-5 text-[var(--warning)]" />
          <h2 className="flex-1 font-arabic font-black text-base text-[var(--text)]">{tr("ترقية الإعلان بالعملات المكتسبة")}</h2>
          <button type="button" onClick={onClose} aria-label={tr("إغلاق")} className="w-11 h-11 min-w-[44px] min-h-[44px] shrink-0 rounded-full hover:bg-[var(--surface-elevated)] text-[var(--text-muted)] flex items-center justify-center"><X className="w-4 h-4" /></button>
        </div>
        <p className="text-xs font-arabic-body text-[var(--text-muted)] mb-4">{tr("عملات مكتسبة فقط بالإحالة والدعوة — لا شراء ولا شحن ولا محفظة نقدية.")}</p>

        {quote && !done && (
          <div role="status" data-testid="earned-coins-boost-quote" className="mb-4 rounded-2xl bg-[var(--surface-elevated)] border border-[var(--border)] p-3 text-xs leading-5 font-arabic-body text-[var(--text)]">
            {quote.balance !== null && <span>{fill(tr("رصيدك قبل الترقية: {n} عملة"), { n: num(quote.balance) })}</span>}
            {quote.isBoosted && quote.boostedUntil && <span> · {fill(tr("الإعلان مميز حالياً حتى {date}"), { date: dateTime(quote.boostedUntil) })}</span>}
          </div>
        )}
        {current.featured && !done && (
          <div role="status" data-testid="earned-coins-already-featured" className="mb-4 rounded-2xl bg-[var(--warning)]/10 border border-[var(--warning)]/40 p-3 text-xs leading-5 font-arabic-body text-[var(--text)]">
            {current.until
              ? fill(tr("الإعلان مميز حالياً حتى {date}"), { date: dateTime(current.until) })
              : tr("إعلان مميز بالعملات المكتسبة")}
          </div>
        )}

        {loading ? (
          <div className="py-8 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-[var(--text-muted)]" /></div>
        ) : loadError || !coins ? (
          <div role="alert" className="rounded-2xl bg-[var(--surface-elevated)] border border-[var(--border)] p-3 text-xs leading-5 font-arabic-body text-[var(--text)]">
            {tr("تعذر تحميل بيانات العملات والدعوات. حاول مرة أخرى.")}
          </div>
        ) : done ? (
          <div role="status" data-testid="earned-coins-upgrade-done" className="space-y-2 text-sm font-arabic-body text-[var(--text)]">
            <p className="font-arabic font-black text-[var(--success)]">{tr("تمت ترقية إعلانك بالعملات المكتسبة")}</p>
            {done.featuredUntil && <p>{fill(tr("ينتهي التمييز في {date}"), { date: dateTime(done.featuredUntil) })}</p>}
            {done.balanceAfter !== null && <p>{animatedFill("رصيدك بعد الترقية: {n} عملة", done.balanceAfter, balance)}</p>}
          </div>
        ) : coins.packages.length === 0 ? (
          <div role="status" className="rounded-2xl bg-[var(--surface-elevated)] border border-[var(--border)] p-3 text-xs leading-5 font-arabic-body text-[var(--text)]">
            {tr("لا توجد باقات تمييز متاحة حالياً.")}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-2 mb-4" role="radiogroup" aria-label={tr("اختر باقة التمييز")}>
              {coins.packages.map((p) => (
                <button key={p.id} type="button" role="radio" aria-checked={productId === p.id}
                  data-testid={`earned-coins-package-${p.id}`}
                  onClick={() => pick(p.id)}
                  className={`min-h-[76px] flex flex-col items-center justify-center gap-1 rounded-2xl border-2 px-2 py-3 text-center transition-colors ${productId === p.id ? "border-[var(--warning)] bg-[var(--warning)]/10" : "border-[var(--border)] bg-[var(--surface-elevated)]"}`}>
                  <div className="font-arabic font-bold text-sm text-[var(--text)]">{p.name || `${p.kind === "boost" ? tr("ترقية الظهور") : p.kind === "feature" ? tr("تمييز الإعلان") : ""}${p.kind ? " · " : ""}${durationLabel(p.duration_hours)}`}</div>
                  <div className="text-xs text-[var(--text-muted)] font-arabic-body">{fill(tr("تكلفة الباقة: {n} عملة"), { n: num(p.cost) })}</div>
                </button>
              ))}
            </div>
            {product && (
              <div className="space-y-2 text-sm font-arabic-body text-[var(--text)]" data-testid="earned-coins-quote">
                <div className="flex justify-between"><span className="text-[var(--text-muted)]">{tr("اختر باقة التمييز")}</span><span className="font-arabic font-bold">{durationLabel(product.duration_hours)}</span></div>
                <div className="flex justify-between"><span>{fill(tr("تكلفة الباقة: {n} عملة"), { n: num(product.cost) })}</span></div>
                {balance !== null && (
                  <>
                    <div className="flex justify-between text-xs text-[var(--text-muted)]"><span>{animatedFill("رصيدك قبل الترقية: {n} عملة", balance)}</span></div>
                    <div className="flex justify-between text-xs text-[var(--text-muted)]"><span>{animatedFill("رصيدك بعد الترقية: {n} عملة", Math.max(0, balance - product.cost))}</span></div>
                  </>
                )}
                <div className="flex justify-between text-xs text-[var(--text-muted)]"><span>{fill(tr("ينتهي التمييز في {date}"), { date: dateTime(endsAt) })}</span></div>
              </div>
            )}
            {insufficient && (
              <div role="alert" data-testid="earned-coins-insufficient" className="mt-3 rounded-2xl bg-[var(--surface-elevated)] border border-[var(--border)] p-3 text-xs leading-5 font-arabic-body text-[var(--text)]">
                {tr("رصيدك غير كافٍ لهذه الباقة. ادعُ أصدقاءك لكسب المزيد.")}{" "}
                <Link to="/coins" onClick={onClose} className="font-bold text-[var(--primary-text)]">{tr("رابط الدعوة")}</Link>
              </div>
            )}
          </>
        )}

        {error && <div role="alert" className="mt-3 text-xs font-arabic-body text-[var(--danger)]">{error}</div>}

        <div className="flex gap-2 mt-5">
          <button type="button" onClick={onClose} className="flex-1 min-h-[48px] rounded-full border border-[var(--border)] px-4 font-arabic font-bold text-sm text-[var(--text)]">{done ? tr("إغلاق") : tr("إلغاء")}</button>
          {!done && (
            <button type="button" onClick={confirm} disabled={busy || loading || !product || insufficient || balance === null}
              data-testid="earned-coins-confirm-btn"
              className="flex-[2] min-h-[48px] rounded-full bg-[var(--warning)] hover:bg-[var(--warning)] text-[var(--on-warning)] px-4 font-arabic font-bold text-sm disabled:opacity-50 flex items-center justify-center gap-2">
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              {tr("أكّد الترقية")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
