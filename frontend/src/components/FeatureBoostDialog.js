import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Sparkles, Loader2, X, AlertTriangle } from "lucide-react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { fill, featureProducts, quoteBlock } from "@/lib/coinsEconomy";
import { useEscapeKey } from "../hooks/useEscapeKey";

// Feature confirm flow (Slice C): pick 1h/2h/24h, fetch the
// server quote, disclose base price, level discount and any scarcity
// markup BEFORE charging, then confirm with expected_cost=final_cost.
// A price that moved between quote and confirm returns 409 with a fresh
// quote; we show the new price and let the user confirm again — a
// scarcity price is never charged without that explicit confirmation.
// Coins are earned only: there is no buy/top-up path from here, the
// insufficient-balance state points at how to earn instead.

// Malformed-payload guards: a quote/product/id field arriving as an
// object/array must never crash React, print "undefined"/"[object
// Object]", stick the dialog on the spinner, or reach confirm as
// expected_cost. Mirror coinsEconomy strictInt (integer numeric
// strings accepted, bool/fraction/NaN rejected).
function strictInt(value) {
    if (typeof value === "boolean") return null;
    if (typeof value === "number") return Number.isInteger(value) ? value : null;
    if (typeof value === "string" && /^[+-]?\d+$/.test(value.trim())) {
        const n = Number(value.trim());
        return Number.isSafeInteger(n) ? n : null;
    }
    return null;
}
function nonNegInt(value) {
    const n = strictInt(value);
    return n !== null && n >= 0 ? n : 0;
}
function validId(value) {
    return (typeof value === "string" && value.trim() !== "")
        || (typeof value === "number" && Number.isFinite(value));
}
function safeQuote(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const base = strictInt(raw.base_cost);
    const final = strictInt(raw.final_cost);
    const balance = strictInt(raw.balance);
    if (base === null || base < 0 || final === null || final < 0
        || balance === null || balance < 0) return null;
    const discounted = strictInt(raw.discounted_cost);
    return {
        ...raw,
        base_cost: base,
        final_cost: final,
        balance,
        discounted_cost: discounted !== null && discounted >= 0 ? discounted : base,
        discount_pct: nonNegInt(raw.discount_pct),
        scarcity_markup_pct: nonNegInt(raw.scarcity_markup_pct),
        concurrent_current: nonNegInt(raw.concurrent_current),
        concurrent_limit: nonNegInt(raw.concurrent_limit),
        level: nonNegInt(raw.level),
    };
}

export default function FeatureBoostDialog({ listingId, products, onClose, onDone }) {
    useEscapeKey(onClose);
    const seenIds = new Set();
    const options = featureProducts(products).filter((p) => {
        if (!validId(p.id) || seenIds.has(String(p.id))) return false;
        seenIds.add(String(p.id));
        return true;
    });
    const [productId, setProductId] = useState(options[0]?.id || "");
    const [quote, setQuote] = useState(null);
    const [already, setAlready] = useState(false);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    useEffect(() => {
        if (!validId(listingId) || !validId(productId)) {
            setQuote(null);
            setLoading(false);
            setError(tr("تعذر تحميل سعر التمييز؛ حاول مرة أخرى."));
            return;
        }
        let active = true;
        setLoading(true);
        setError("");
        api.get(`/listings/${encodeURIComponent(listingId)}/boost/quote`, { params: { product_id: productId } })
            .then(({ data }) => {
                if (!active) return;
                setQuote(safeQuote(data?.quote));
                setAlready(!!data?.already_featured);
            })
            .catch((e) => {
                if (!active) return;
                setQuote(null);
                const detail = e?.response?.data?.detail;
                setError(typeof detail === "string" ? detail : tr("تعذر تحميل سعر التمييز؛ حاول مرة أخرى."));
            })
            .finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [listingId, productId]);

    const block = already ? "already" : quoteBlock(quote);
    const durationLabel = (hours) => hours === 1 ? tr("ساعة واحدة")
        : hours === 2 ? tr("ساعتان") : fill(tr("{n} ساعة"), { n: hours });

    const confirm = async () => {
        if (!quote || block || !validId(listingId) || !validId(productId)) return;
        setBusy(true);
        setError("");
        try {
            const key = `boost_${listingId}_${productId}_${Date.now()}`;
            const { data } = await api.post(`/listings/${encodeURIComponent(listingId)}/boost`, {
                product_id: productId,
                idempotency_key: key,
                expected_cost: quote.final_cost,
            });
            onDone?.(data);
            onClose?.();
        } catch (e) {
            const detail = e?.response?.data?.detail;
            if (detail && typeof detail === "object" && detail.quote) {
                // Price/limit state moved: show the fresh quote, charge nothing.
                setQuote(safeQuote(detail.quote));
                setError(tr("تغيّر سعر التمييز أو حدّه؛ راجع السعر النهائي الجديد وأكّده إن وافقت."));
            } else if (detail && typeof detail === "object" && detail.code === "already_featured") {
                setAlready(true);
                setError(tr("الإعلان مميز بالفعل؛ يمكن إعادة تمييزه بعد انتهاء التمييز الحالي."));
            } else {
                setError(typeof detail === "string" ? detail : tr("تعذر الترويج؛ تحقق من رصيد Coins."));
            }
        } finally {
            setBusy(false);
        }
    };

    const blockMessage = {
        already: tr("الإعلان مميز بالفعل؛ يمكن إعادة تمييزه بعد انتهاء التمييز الحالي."),
        spend_locked: tr("صرف Coins مقفل حتى توثّق حسابك وتنشر إعلاناً معتمداً."),
        concurrent: tr("وصلت إلى حد الإعلانات المميزة المتزامنة لمستواك؛ انتظر انتهاء تمييز قائم أو ارفع مستواك."),
        cap: tr("اكتملت نسبة الإعلانات المميزة في هذا القسم والمدينة حالياً؛ حاول لاحقاً."),
        insufficient: tr("رصيد Coins غير كافٍ لهذا التمييز. Coins تُكسب فقط ولا تُشترى — انشر إعلانات أو ادعُ أصدقاءك لكسب المزيد."),
    }[block];

    return (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-3" role="dialog" aria-modal="true" aria-label={tr("تمييز الإعلان")} data-testid="feature-boost-dialog">
            <div className="bg-[var(--surface)] rounded-3xl border border-[var(--border)] w-full max-w-md p-5 max-h-[92vh] overflow-y-auto">
                <div className="flex items-center gap-2 mb-1">
                    <Sparkles className="w-5 h-5 text-amber-600" />
                    <h2 className="flex-1 font-arabic font-black text-base text-[var(--text)]">{tr("تمييز الإعلان")}</h2>
                    <button onClick={onClose} aria-label={tr("إغلاق")} className="p-1.5 rounded-full hover:bg-[var(--surface-elevated)] text-[var(--text-muted)]"><X className="w-4 h-4" /></button>
                </div>
                <p className="text-xs font-arabic-body text-[var(--text-muted)] mb-4">{tr("يُخصم من رصيد Coins فقط، ولن يُخصم أي مبلغ قبل تأكيدك السعر النهائي.")}</p>

                <div className="grid grid-cols-3 gap-2 mb-4" role="radiogroup" aria-label={tr("اختر مدة التمييز")}>
                    {options.map((product) => (
                        <button key={product.id} role="radio" aria-checked={productId === product.id}
                            data-testid={`feature-option-${product.id}`}
                            onClick={() => setProductId(product.id)}
                            className={`rounded-2xl border-2 px-2 py-3 text-center transition-colors ${productId === product.id ? "border-amber-500 bg-amber-500/10" : "border-[var(--border)] bg-[var(--surface-elevated)]"}`}>
                            <div className="font-arabic font-black text-sm text-[var(--text)]">{durationLabel(Number(product.duration_hours))}</div>
                            <div className="font-latin text-xs text-[var(--text-muted)] tabular-nums">{product.cost} Coins</div>
                        </button>
                    ))}
                </div>

                {loading ? (
                    <div className="py-8 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-[var(--text-muted)]" /></div>
                ) : quote ? (
                    <div className="space-y-2 text-sm font-arabic-body text-[var(--text)]" data-testid="feature-quote">
                        <div className="flex justify-between"><span className="text-[var(--text-muted)]">{tr("السعر الأساسي")}</span><span className="font-latin font-bold tabular-nums">{quote.base_cost} Coins</span></div>
                        {Number(quote.discount_pct) > 0 && (
                            <div className="flex justify-between text-emerald-600"><span>{fill(tr("خصم مستواك ({pct}٪)"), { pct: quote.discount_pct })}</span><span className="font-latin font-bold tabular-nums">−{Number(quote.base_cost) - Number(quote.discounted_cost)} Coins</span></div>
                        )}
                        {quote.scarcity_applied && (
                            <div className="flex gap-2 rounded-2xl bg-amber-500/10 border border-amber-500/40 p-3 text-xs leading-5" data-testid="feature-scarcity">
                                <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
                                <span>{fill(tr("ازدحام التمييز في هذا القسم والمدينة رفع السعر مؤقتاً بنسبة {pct}٪. السعر النهائي أدناه هو ما سيُخصم بعد تأكيدك فقط، ويمكنك الانتظار حتى يخف الازدحام."), { pct: quote.scarcity_markup_pct })}</span>
                            </div>
                        )}
                        <div className="flex justify-between border-t border-[var(--border)] pt-2"><span className="font-arabic font-black">{tr("السعر النهائي")}</span><span className="font-latin font-black text-lg tabular-nums" data-testid="feature-final-cost">{quote.final_cost} Coins</span></div>
                        <div className="flex justify-between text-xs text-[var(--text-muted)]"><span>{tr("رصيدك")}</span><span className="font-latin tabular-nums">{quote.balance} Coins</span></div>
                        <div className="flex justify-between text-xs text-[var(--text-muted)]"><span>{fill(tr("إعلانات مميزة الآن: {current} من {limit} (حد مستواك)"), { current: quote.concurrent_current, limit: quote.concurrent_limit })}</span><span>{fill(tr("المستوى {level}"), { level: quote.level })}</span></div>
                    </div>
                ) : null}

                {blockMessage && !loading && (
                    <div role="alert" data-testid={`feature-block-${block}`} className="mt-3 rounded-2xl bg-[var(--surface-elevated)] border border-[var(--border)] p-3 text-xs leading-5 font-arabic-body text-[var(--text)]">
                        {blockMessage}
                        {block === "insufficient" && <> <Link to="/wallet" onClick={onClose} className="font-bold text-[var(--primary)]">{tr("كيف تكسب Coins؟")}</Link></>}
                    </div>
                )}
                {error && <div role="alert" className="mt-3 text-xs font-arabic-body text-red-600">{error}</div>}

                <div className="flex gap-2 mt-5">
                    <button onClick={onClose} className="flex-1 rounded-full border border-[var(--border)] px-4 py-2.5 font-arabic font-bold text-sm text-[var(--text)]">{tr("إلغاء")}</button>
                    <button onClick={confirm} disabled={busy || loading || !!block} data-testid="feature-confirm-btn"
                        className="flex-[2] rounded-full bg-amber-500 hover:bg-amber-400 text-white px-4 py-2.5 font-arabic font-black text-sm disabled:opacity-50 flex items-center justify-center gap-2">
                        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                        {quote ? fill(tr("أكّد التمييز مقابل {n} Coins"), { n: quote.final_cost }) : tr("تمييز الإعلان")}
                    </button>
                </div>
            </div>
        </div>
    );
}
