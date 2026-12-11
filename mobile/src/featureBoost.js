import { Alert } from "react-native";
import api from "./api";
import { fill, featureProducts, quoteBlock } from "./coinsEconomy";

// Feature confirm flow (Slice C), shared by My Listings and
// Listing Detail: pick 1h/2h/24h, fetch the server quote, disclose
// base price, level discount and any scarcity markup, then confirm
// with expected_cost=final_cost. A moved price (409 + fresh quote)
// re-discloses; nothing is charged without explicit confirmation.
// Coins are earned only — no buy/top-up path from here.
export function promptFeatureBoost({ t, listingId, products, onDone }) {
  const options = featureProducts(products);
  const durationLabel = (hours) => hours === 1 ? t("ساعة واحدة")
    : hours === 2 ? t("ساعتان") : fill(t("{n} ساعة"), { n: hours });

  const confirmQuote = (product, quote, already) => {
    const block = already ? "already" : quoteBlock(quote);
    const lines = [
      `${t("السعر الأساسي")}: ${quote.base_cost} Coins`,
      ...(Number(quote.discount_pct) > 0
        ? [`${fill(t("خصم مستواك ({pct}٪)"), { pct: quote.discount_pct })}: −${Number(quote.base_cost) - Number(quote.discounted_cost)} Coins`] : []),
      ...(quote.scarcity_applied
        ? [fill(t("ازدحام التمييز في هذا القسم والمدينة رفع السعر مؤقتاً بنسبة {pct}٪. السعر النهائي أدناه هو ما سيُخصم بعد تأكيدك فقط، ويمكنك الانتظار حتى يخف الازدحام."), { pct: quote.scarcity_markup_pct })] : []),
      `${t("السعر النهائي")}: ${quote.final_cost} Coins`,
      `${t("رصيدك")}: ${quote.balance} Coins`,
      fill(t("إعلانات مميزة الآن: {current} من {limit} (حد مستواك)"), { current: quote.concurrent_current, limit: quote.concurrent_limit }),
    ];
    const blockText = {
      already: t("الإعلان مميز بالفعل؛ يمكن إعادة تمييزه بعد انتهاء التمييز الحالي."),
      spend_locked: t("صرف Coins مقفل حتى توثّق حسابك وتنشر إعلاناً معتمداً."),
      concurrent: t("وصلت إلى حد الإعلانات المميزة المتزامنة لمستواك؛ انتظر انتهاء تمييز قائم أو ارفع مستواك."),
      cap: t("اكتملت نسبة الإعلانات المميزة في هذا القسم والمدينة حالياً؛ حاول لاحقاً."),
      insufficient: t("رصيد Coins غير كافٍ لهذا التمييز. Coins تُكسب فقط ولا تُشترى — انشر إعلانات أو ادعُ أصدقاءك لكسب المزيد."),
    }[block];
    Alert.alert(t("تمييز الإعلان"), [...lines, ...(blockText ? [blockText] : [])].join("\n"), [
      { text: t("إلغاء"), style: "cancel" },
      ...(!block ? [{
        text: fill(t("أكّد التمييز مقابل {n} Coins"), { n: quote.final_cost }),
        onPress: async () => {
          try {
            const key = `boost_${listingId}_${product.id}_${Date.now()}`;
            const { data } = await api.post(`/listings/${listingId}/boost`, {
              product_id: product.id, idempotency_key: key,
              expected_cost: quote.final_cost,
            });
            Alert.alert(t("تم"), t("تم ترويج الإعلان بنجاح"));
            onDone?.(data);
          } catch (e) {
            const detail = e?.response?.data?.detail;
            if (detail && typeof detail === "object" && detail.quote) {
              Alert.alert(t("تنبيه"), t("تغيّر سعر التمييز أو حدّه؛ راجع السعر النهائي الجديد وأكّده إن وافقت."), [
                { text: t("إلغاء"), style: "cancel" },
                { text: t("عرض السعر الجديد"), onPress: () => confirmQuote(product, detail.quote, false) },
              ]);
            } else {
              Alert.alert(t("تعذر الترويج"), typeof detail === "string" ? detail : t("تحقق من رصيد Coins ثم أعد المحاولة."));
            }
          }
        },
      }] : []),
    ]);
  };

  const choose = async (product) => {
    try {
      const { data } = await api.get(`/listings/${listingId}/boost/quote`, { params: { product_id: product.id } });
      confirmQuote(product, data.quote, !!data.already_featured);
    } catch (e) {
      const detail = e?.response?.data?.detail;
      Alert.alert(t("تعذر الترويج"), typeof detail === "string" ? detail : t("تعذر تحميل سعر التمييز؛ حاول مرة أخرى."));
    }
  };

  Alert.alert(
    t("اختر مدة التمييز"),
    t("يُخصم من رصيد Coins فقط، ولن يُخصم أي مبلغ قبل تأكيدك السعر النهائي."),
    [...options.map((product) => ({
      text: `${durationLabel(Number(product.duration_hours))} · ${product.cost} Coins`,
      onPress: () => choose(product),
    })), { text: t("إلغاء"), style: "cancel" }],
  );
}
