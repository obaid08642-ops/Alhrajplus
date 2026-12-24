import { Alert } from "react-native";
import api from "./api";
import { fill, featureProducts, quoteBlock } from "./coinsEconomy";

// Feature confirm flow (Slice C), shared by My Listings and
// Listing Detail: pick 1h/2h/24h, fetch the server quote, disclose
// base price, level discount and any scarcity markup, then confirm
// with expected_cost=final_cost. A moved price (409 + fresh quote)
// re-discloses; nothing is charged without explicit confirmation.
// Coins are earned only — no buy/top-up path from here.

// Malformed server/caller values must never reach the confirm
// disclosure or the spend request: a quote field rendered as
// "[object Object] Coins" is not informed confirmation, a null
// 409 quote crashed confirmQuote outside any try, and an
// unvalidated listing/product id was interpolated straight into
// the request path and idempotency key. Fail closed with the
// existing generic copy; healthy quotes render/send unchanged
// (integer strings normalise to the same integer).
const CTRL_RE = /[\u0000-\u001F\u007F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const CTRL_TEST = /[\u0000-\u001F\u007F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;
const safeGet = (o, k) => { try { return o?.[k]; } catch { return undefined; } };
function strictNonNegativeInt(value) {
  if (typeof value === "boolean") return null;
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value === "string" && value.length <= 32 && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}
function cleanId(value) {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  }
  if (typeof value !== "string") return null;
  if (value.length > 160) return null;
  const id = value.trim();
  return id && id !== "." && id !== ".." && id.length <= 128
    && !/[\s/\\?#%\u0000-\u001f\u007f]/.test(id) && !CTRL_TEST.test(id)
    ? id : null;
}
function cleanQuote(quote) {
  if (!quote || typeof quote !== "object" || Array.isArray(quote)) return null;
  const out = {};
  for (const key of ["base_cost", "discounted_cost", "final_cost",
    "balance", "concurrent_current", "concurrent_limit"]) {
    const n = strictNonNegativeInt(safeGet(quote, key));
    if (n === null) return null;
    out[key] = n;
  }
  if (out.discounted_cost > out.base_cost) return null;
  const rawPct = safeGet(quote, "discount_pct");
  const pct = rawPct === undefined || rawPct === null ? 0 : rawPct;
  if (typeof pct !== "number" || !Number.isFinite(pct) || pct < 0 || pct > 100) {
    return null;
  }
  out.discount_pct = pct;
  out.scarcity_applied = safeGet(quote, "scarcity_applied") === true;
  if (out.scarcity_applied) {
    const markup = safeGet(quote, "scarcity_markup_pct");
    if (typeof markup !== "number" || !Number.isFinite(markup)
        || markup < 0 || markup > 1000) return null;
    out.scarcity_markup_pct = markup;
  }
  return out;
}
function errorDetail(e) {
  try {
    const detail = safeGet(safeGet(safeGet(e, "response"), "data"), "detail");
    if (typeof detail === "string") return detail.replace(CTRL_RE, "").slice(0, 500);
    return detail && typeof detail === "object" ? detail : null;
  } catch (_) { return null; }
}

export function promptFeatureBoost(args) {
  const bag = args && typeof args === "object" ? args : {};
  const t = safeGet(bag, "t");
  const products = safeGet(bag, "products");
  const onDone = safeGet(bag, "onDone");
  if (typeof t !== "function") return;
  const tr = (key) => {
    try {
      const value = t(key);
      return typeof value === "string" && value && !CTRL_TEST.test(value.slice(0, 1000))
        ? value.slice(0, 1000) : key;
    } catch (_) { return key; }
  };
  const listing = cleanId(safeGet(bag, "listingId"));
  let rawProducts = [];
  try { rawProducts = featureProducts(products); } catch (_) { rawProducts = []; }
  const seenProductIds = new Set();
  const options = (Array.isArray(rawProducts) ? rawProducts : [])
    .map((product) => {
      if (!product || typeof product !== "object") return null;
      const id = cleanId(safeGet(product, "id"));
      const hours = strictNonNegativeInt(safeGet(product, "duration_hours"));
      const cost = strictNonNegativeInt(safeGet(product, "cost"));
      if (!id || seenProductIds.has(id) || ![1, 2, 24].includes(hours) || cost === null) {
        return null;
      }
      seenProductIds.add(id);
      return { id, duration_hours: hours, cost };
    })
    .filter(Boolean);
  let inFlight = false;
  const durationLabel = (hours) => hours === 1 ? tr("ساعة واحدة")
    : hours === 2 ? tr("ساعتان") : fill(tr("{n} ساعة"), { n: hours });

  const confirmQuote = (product, rawQuote, already) => {
    const quote = cleanQuote(rawQuote);
    if (!quote) {
      Alert.alert(tr("تعذر الترويج"), tr("تعذر تحميل سعر التمييز؛ حاول مرة أخرى."));
      return;
    }
    const block = already ? "already" : quoteBlock(quote);
    const lines = [
      `${tr("السعر الأساسي")}: ${quote.base_cost} Coins`,
      ...(Number(quote.discount_pct) > 0
        ? [`${fill(tr("خصم مستواك ({pct}٪)"), { pct: quote.discount_pct })}: −${Number(quote.base_cost) - Number(quote.discounted_cost)} Coins`] : []),
      ...(quote.scarcity_applied
        ? [fill(tr("ازدحام التمييز في هذا القسم والمدينة رفع السعر مؤقتاً بنسبة {pct}٪. السعر النهائي أدناه هو ما سيُخصم بعد تأكيدك فقط، ويمكنك الانتظار حتى يخف الازدحام."), { pct: quote.scarcity_markup_pct })] : []),
      `${tr("السعر النهائي")}: ${quote.final_cost} Coins`,
      `${tr("رصيدك")}: ${quote.balance} Coins`,
      fill(tr("إعلانات مميزة الآن: {current} من {limit} (حد مستواك)"), { current: quote.concurrent_current, limit: quote.concurrent_limit }),
    ];
    const blockText = {
      already: tr("الإعلان مميز بالفعل؛ يمكن إعادة تمييزه بعد انتهاء التمييز الحالي."),
      spend_locked: tr("صرف Coins مقفل حتى توثّق حسابك وتنشر إعلاناً معتمداً."),
      concurrent: tr("وصلت إلى حد الإعلانات المميزة المتزامنة لمستواك؛ انتظر انتهاء تمييز قائم أو ارفع مستواك."),
      cap: tr("اكتملت نسبة الإعلانات المميزة في هذا القسم والمدينة حالياً؛ حاول لاحقاً."),
      insufficient: tr("رصيد Coins غير كافٍ لهذا التمييز. Coins تُكسب فقط ولا تُشترى — انشر إعلانات أو ادعُ أصدقاءك لكسب المزيد."),
    }[block];
    Alert.alert(tr("تمييز الإعلان"), [...lines, ...(blockText ? [blockText] : [])].join("\n"), [
      { text: tr("إلغاء"), style: "cancel" },
      ...(!block ? [{
        text: fill(tr("أكّد التمييز مقابل {n} Coins"), { n: quote.final_cost }),
        onPress: async () => {
          if (inFlight) return;
          inFlight = true;
          try {
            const key = `boost_${listing}_${product.id}_${Date.now()}`;
            const res = await api.post(`/listings/${listing}/boost`, {
              product_id: product.id, idempotency_key: key,
              expected_cost: quote.final_cost,
            });
            Alert.alert(tr("تم"), tr("تم ترويج الإعلان بنجاح"));
            try { if (typeof onDone === "function") onDone(safeGet(res, "data")); } catch (_) { /* already charged */ }
          } catch (e) {
            const detail = errorDetail(e);
            if (detail && typeof detail === "object" && safeGet(detail, "quote")) {
              Alert.alert(tr("تنبيه"), tr("تغيّر سعر التمييز أو حدّه؛ راجع السعر النهائي الجديد وأكّده إن وافقت."), [
                { text: tr("إلغاء"), style: "cancel" },
                { text: tr("عرض السعر الجديد"), onPress: () => confirmQuote(product, safeGet(detail, "quote"), false) },
              ]);
            } else {
              Alert.alert(tr("تعذر الترويج"), typeof detail === "string" ? detail : tr("تحقق من رصيد Coins ثم أعد المحاولة."));
            }
          } finally { inFlight = false; }
        },
      }] : []),
    ]);
  };

  const choose = async (product) => {
    if (inFlight) return;
    inFlight = true;
    try {
      const res = await api.get(`/listings/${listing}/boost/quote`, { params: { product_id: product.id } });
      const data = safeGet(res, "data");
      const payload = data && typeof data === "object" ? data : {};
      confirmQuote(product, safeGet(payload, "quote"),
        safeGet(payload, "already_featured") === true);
    } catch (e) {
      const detail = errorDetail(e);
      Alert.alert(tr("تعذر الترويج"), typeof detail === "string" ? detail : tr("تعذر تحميل سعر التمييز؛ حاول مرة أخرى."));
    } finally { inFlight = false; }
  };

  if (!listing || !options.length) {
    Alert.alert(tr("تعذر الترويج"), tr("تعذر تحميل سعر التمييز؛ حاول مرة أخرى."));
    return;
  }
  Alert.alert(
    tr("اختر مدة التمييز"),
    tr("يُخصم من رصيد Coins فقط، ولن يُخصم أي مبلغ قبل تأكيدك السعر النهائي."),
    [...options.map((product) => ({
      text: `${durationLabel(strictNonNegativeInt(product.duration_hours))} · ${strictNonNegativeInt(product.cost)} Coins`,
      onPress: () => choose(product),
    })), { text: tr("إلغاء"), style: "cancel" }],
  );
}
