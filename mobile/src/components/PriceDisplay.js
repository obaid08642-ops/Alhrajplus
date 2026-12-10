// Phase 4 slices 4D-1/4D-2 (mobile): the single honest price renderer.
//
// One place decides what a listing's price line says, from price_mode +
// category, so cards, detail, favorites, similar, chat and reels can never
// disagree — and a job/service/free/on-request listing can never render as
// the legacy open-to-offers label again.
//
// Data shapes tolerated (detail = full payload, cards = slim projection):
//   listing.price / currency, custom_fields.price_mode (Phase 3),
//   jobs: custom_fields.salary_min/salary_max/salary_period,
//   services: custom_fields.rate + pricing_type.
// Flat top-level price_mode/salary_*/rate are also read, so if the backend
// slim projection grows those fields the cards light up with no client
// change. Until then a slim job card honestly degrades to the
// after-interview label and a slim service card to on-request wording —
// never to a fabricated amount and never to the sale label.
import { Text, StyleSheet } from "react-native";
import { useI18n } from "../I18nContext";
import { colors } from "../theme";

const num = v => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const fmt = n => Number(n).toLocaleString();

// Pure classification — no i18n, unit-testable in plain node.
// kind: salary | salary_tbd | service_from | service_on_request | free |
//       on_request | negotiable | fixed | legacy_som
export function priceInfo(listing) {
  const l = listing || {};
  const cf = l.custom_fields || {};
  const category = l.category || "";
  const subcategory = l.subcategory || "";
  const isJob = category === "jobs"
    || subcategory === "job_offer" || subcategory === "job_seeker";
  const currency = (isJob && cf.salary_currency) || l.currency || cf.currency || "";
  const mode = cf.price_mode || l.price_mode
    || (cf.negotiable === true || cf.negotiable === "yes" ? "negotiable" : null);
  const price = num(l.price);

  if (isJob) {
    const min = num(cf.salary_min ?? l.salary_min)
      ?? num(cf.expected_salary_min) ?? num(cf.expected_salary ?? l.expected_salary)
      ?? price;
    const max = num(cf.salary_max ?? l.salary_max) ?? num(cf.expected_salary_max);
    if (min || max) {
      return {
        kind: "salary", amount: min || max, amountMax: min && max && max !== min ? max : null,
        currency, period: cf.salary_period || l.salary_period || null, hasPrice: true,
      };
    }
    return { kind: "salary_tbd", currency, hasPrice: false };
  }

  if (mode === "free") return { kind: "free", currency, hasPrice: false };
  if (mode === "on_request") return { kind: "on_request", currency, hasPrice: false };

  if (category === "services") {
    const rate = price ?? num(cf.rate ?? l.rate);
    if (rate) {
      return {
        kind: "service_from", amount: rate, currency,
        period: cf.pricing_type || null, hasPrice: true,
      };
    }
    return { kind: "service_on_request", currency, hasPrice: false };
  }

  if (price) {
    return {
      kind: mode === "negotiable" ? "negotiable" : "fixed",
      amount: price, currency, hasPrice: true,
    };
  }
  // Legacy standard sale with no stored price/mode: the only remaining
  // case allowed to say open-to-offers.
  return { kind: "legacy_som", currency, hasPrice: false };
}

// Offer / price-alert actions only make sense on a real numeric price and
// never on jobs (salary is not an offer target), free or no-price ads.
export function canOfferOrAlert(listing) {
  if (!listing || listing.category === "jobs") return false;
  // Auctions take bids, not offers/alerts — never both at once.
  const cf = listing.custom_fields || {};
  if (listing.category === "auctions" || listing.listing_format === "auction"
    || cf.is_auction === true || cf.is_auction === "yes") return false;
  const info = priceInfo(listing);
  return info.hasPrice && ["fixed", "negotiable", "service_from"].includes(info.kind);
}

const SALARY_PERIOD_KEYS = { monthly: "شهرياً", annual: "سنوياً", yearly: "سنوياً", daily: "يومياً", hourly: "بالساعة", per_visit: "للزيارة", per_task: "للمهمة", per_m2: "للمتر المربع", subscription: "اشتراك" }; // i18n-data: keys resolved via t() below
const SERVICE_PERIOD_KEYS = { hourly: "بالساعة", daily: "يومياً", monthly: "شهرياً", per_visit: "للزيارة", per_task: "للمهمة", per_m2: "للمتر المربع", subscription: "اشتراك" }; // i18n-data: keys resolved via t() below

export function priceLabel(listing, t) {
  const info = priceInfo(listing);
  const cur = info.currency || t("ر.س");
  switch (info.kind) {
    case "salary": {
      const range = info.amountMax ? `${fmt(info.amount)} – ${fmt(info.amountMax)}` : fmt(info.amount);
      const periodKey = SALARY_PERIOD_KEYS[info.period];
      return `${range} ${cur}${periodKey ? ` ${t(periodKey)}` : ""}`;
    }
    case "salary_tbd": return t("يُحدد بعد المقابلة");
    case "service_from": {
      const periodKey = SERVICE_PERIOD_KEYS[info.period];
      return `${t("يبدأ من")} ${fmt(info.amount)} ${cur}${periodKey ? ` ${t(periodKey)}` : ""}`;
    }
    case "service_on_request": return t("حسب الطلب");
    case "free": return t("مجاني");
    case "on_request": return t("السعر عند التواصل");
    case "negotiable":
      return info.amount ? `${fmt(info.amount)} ${cur} · ${t("قابل للتفاوض")}` : t("قابل للتفاوض");
    case "fixed": return `${fmt(info.amount)} ${cur}`;
    default: return t("على السوم");
  }
}

export default function PriceDisplay({ listing, size = "card", color, testID }) {
  const { t } = useI18n();
  const info = priceInfo(listing);
  const label = priceLabel(listing, t);
  const muted = !info.hasPrice && info.kind !== "free";
  return (
    <Text
      testID={testID || `price-${info.kind}`}
      style={[
        size === "detail" ? styles.detail : styles.card,
        muted && styles.muted,
        muted && size !== "detail" && styles.mutedCard,
        info.kind === "free" && styles.free,
        color ? { color } : null,
      ]}
      numberOfLines={1}
    >
      {label}
    </Text>
  );
}

const styles = StyleSheet.create({
  card: { fontSize: 15, fontWeight: "900", color: colors.primary },
  detail: { fontSize: 24, fontWeight: "900", color: colors.primary },
  muted: { fontWeight: "700", color: colors.textMuted },
  mutedCard: { fontSize: 12 },
  free: { color: "#059669" },
});
