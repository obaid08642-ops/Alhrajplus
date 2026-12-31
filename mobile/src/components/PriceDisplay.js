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
import { Text, StyleSheet, View } from "react-native";
import { AnimatedNumber } from "./ui/motion";
import { useI18n } from "../I18nContext";
import { colors, font } from "../theme";
import { useThemeMode } from "../ThemeContext";

const isRecord = v => Boolean(v) && typeof v === "object" && !Array.isArray(v);
// Only a real number or a plain decimal string is an amount.
// Number() coercion minted prices from true (-> 1), ["5"] (-> 5)
// and "0x10" (-> 16), so a malformed payload rendered a fabricated
// fixed price instead of the honest no-price label.
// Amounts are capped at 1e12: a malformed 1e308 / 300-digit payload
// otherwise formats into an unbounded label string.
const num = v => {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 && v <= 1e12 ? v : null;
  if (typeof v === "string" && v.length <= 32 && /^\d+(\.\d+)?$/.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isFinite(n) && n > 0 && n <= 1e12 ? n : null;
  }
  return null;
};
// Raw-length cap before trim (no unbounded scan) and control/bidi
// characters rejected: currency/category/mode text must never inject
// a newline or direction override into the price line.
const str = (v, max = 64) => {
  if (typeof v !== "string" || v.length > max + 32) return "";
  const s = v.trim();
  return s && s.length <= max && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(s) ? s : "";
};
const lowerOrNull = (v) => (v ? v.toLowerCase() : null);
function field(obj, key) {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
}
function wrapT(tRaw, cap) {
    // t throwing / returning a non-string or a huge value falls back
    // to the source Arabic label instead of handing <Text> an object
    // child or an unbounded string.
    return (key) => {
        try {
            const value = typeof tRaw === "function" ? tRaw(key) : null;
            return typeof value === "string" && value ? value.slice(0, cap) : key;
        } catch (_) {
            return key;
        }
    };
}
function safeT(useI18nFn, cap) {
    // A missing/throwing i18n context (provider not yet mounted,
    // malformed value) degrades to the source Arabic label, never a
    // crash of the host screen.
    let i18n = null;
    try { i18n = useI18nFn(); } catch (_) { i18n = null; }
    return wrapT(field(i18n, "t"), cap);
}

const fmt = n => Number(n).toLocaleString();

// Pure classification — no i18n, unit-testable in plain node.
// kind: salary | salary_tbd | service_from | service_on_request | free |
//       on_request | negotiable | fixed | legacy_som
export function priceInfo(listing) {
  // Throwing getters anywhere in the payload are malformed data to
  // degrade from (honest no-price label), never a crash; currency
  // is length-capped so it cannot flood the price line.
  const l = isRecord(listing) ? listing : {};
  const rawCf = field(l, "custom_fields");
  const cf = isRecord(rawCf) ? rawCf : {};
  const category = str(field(l, "category")).toLowerCase();
  const subcategory = str(field(l, "subcategory")).toLowerCase();
  const isJob = category === "jobs"
    || subcategory === "job_offer" || subcategory === "job_seeker";
  const currency = (isJob && str(field(cf, "salary_currency"), 16)) || str(field(l, "currency"), 16) || str(field(cf, "currency"), 16);
  const negotiable = field(cf, "negotiable");
  const mode = lowerOrNull(str(field(cf, "price_mode")) || str(field(l, "price_mode"))
    || (negotiable === true || negotiable === "yes" || negotiable === "true" ? "negotiable" : null));
  const price = num(field(l, "price"));

  if (isJob) {
    const min = num(field(cf, "salary_min") ?? field(l, "salary_min"))
      ?? num(field(cf, "expected_salary_min")) ?? num(field(cf, "expected_salary") ?? field(l, "expected_salary"))
      ?? price;
    const max = num(field(cf, "salary_max") ?? field(l, "salary_max")) ?? num(field(cf, "expected_salary_max"));
    // A reversed stored range still renders low – high, never 5,000 – 3,000.
    const lo = min && max ? Math.min(min, max) : min || max;
    const hi = min && max && max !== min ? Math.max(min, max) : null;
    if (min || max) {
      return Object.freeze({
        kind: "salary", amount: lo, amountMax: hi,
        currency, period: lowerOrNull(str(field(cf, "salary_period")) || str(field(l, "salary_period"))), hasPrice: true,
      });
    }
    return Object.freeze({ kind: "salary_tbd", currency, hasPrice: false });
  }

  if (mode === "free") return Object.freeze({ kind: "free", currency, hasPrice: false });
  if (mode === "on_request") return Object.freeze({ kind: "on_request", currency, hasPrice: false });

  if (category === "services") {
    const rate = price ?? num(field(cf, "rate") ?? field(l, "rate"));
    if (rate) {
      return Object.freeze({
        kind: "service_from", amount: rate, currency,
        period: lowerOrNull(str(field(cf, "pricing_type"))), hasPrice: true,
      });
    }
    return Object.freeze({ kind: "service_on_request", currency, hasPrice: false });
  }

  if (price) {
    return Object.freeze({
      kind: mode === "negotiable" ? "negotiable" : "fixed",
      amount: price, currency, hasPrice: true,
    });
  }
  // Legacy standard sale with no stored price/mode: the only remaining
  // case allowed to say open-to-offers.
  return Object.freeze({ kind: "legacy_som", currency, hasPrice: false });
}

// Offer / price-alert actions only make sense on a real numeric price and
// never on jobs (salary is not an offer target), free or no-price ads.
export function canOfferOrAlert(listing) {
  if (!isRecord(listing)) return false;
  const category = str(field(listing, "category")).toLowerCase();
  const subcategory = str(field(listing, "subcategory")).toLowerCase();
  if (category === "jobs" || subcategory === "job_offer" || subcategory === "job_seeker") return false;
  // Auctions take bids, not offers/alerts — never both at once.
  const rawCf = field(listing, "custom_fields");
  const cf = isRecord(rawCf) ? rawCf : {};
  const isAuction = field(cf, "is_auction");
  if (category === "auctions" || str(field(listing, "listing_format")).toLowerCase() === "auction"
    || isAuction === true || isAuction === "yes" || isAuction === "true") return false;
  const info = priceInfo(listing);
  return info.hasPrice && ["fixed", "negotiable", "service_from"].includes(info.kind);
}

const SALARY_PERIOD_KEYS = Object.freeze({ monthly: "شهرياً", annual: "سنوياً", yearly: "سنوياً", daily: "يومياً", hourly: "بالساعة", per_visit: "للزيارة", per_task: "للمهمة", per_m2: "للمتر المربع", subscription: "اشتراك" }); // i18n-data: keys resolved via t() below
const SERVICE_PERIOD_KEYS = Object.freeze({ hourly: "بالساعة", daily: "يومياً", monthly: "شهرياً", per_visit: "للزيارة", per_task: "للمهمة", per_m2: "للمتر المربع", subscription: "اشتراك" }); // i18n-data: keys resolved via t() below

export function priceLabel(listing, t) {
  const info = priceInfo(listing);
  const tr = wrapT(t, 500);
  const cur = info.currency || tr("ر.س");
  switch (info.kind) {
    case "salary": {
      const range = info.amountMax ? `${fmt(info.amount)} – ${fmt(info.amountMax)}` : fmt(info.amount);
      const rawPeriodKey = Object.prototype.hasOwnProperty.call(SALARY_PERIOD_KEYS, info.period) ? SALARY_PERIOD_KEYS[info.period] : null;
      const periodKey = typeof rawPeriodKey === "string" ? rawPeriodKey : null;
      return `${range} ${cur}${periodKey ? ` ${tr(periodKey)}` : ""}`;
    }
    case "salary_tbd": return tr("يُحدد بعد المقابلة");
    case "service_from": {
      const rawPeriodKey = Object.prototype.hasOwnProperty.call(SERVICE_PERIOD_KEYS, info.period) ? SERVICE_PERIOD_KEYS[info.period] : null;
      const periodKey = typeof rawPeriodKey === "string" ? rawPeriodKey : null;
      return `${tr("يبدأ من")} ${fmt(info.amount)} ${cur}${periodKey ? ` ${tr(periodKey)}` : ""}`;
    }
    case "service_on_request": return tr("حسب الطلب");
    case "free": return tr("مجاني");
    case "on_request": return tr("السعر عند التواصل");
    case "negotiable":
      return info.amount ? `${fmt(info.amount)} ${cur} · ${tr("قابل للتفاوض")}` : tr("قابل للتفاوض");
    case "fixed": return `${fmt(info.amount)} ${cur}`;
    default: return tr("على السوم");
  }
}

export default function PriceDisplay(props = {}) {
  // Omitted/null props, throwing prop getters, and a missing or
  // throwing i18n context render the honest label, never a crash;
  // color/testID only pass through as bounded strings.
  const listing = field(props, "listing");
  const size = field(props, "size") ?? "card";
  const rawColor = field(props, "color");
  const color = typeof rawColor === "string" && rawColor.length <= 32 ? rawColor : null;
  const rawTestID = field(props, "testID");
  const testID = typeof rawTestID === "string" && rawTestID && rawTestID.length <= 128 ? rawTestID : null;
  const t = safeT(useI18n, 500);
  let palette = colors; try { palette = { ...colors, ...(useThemeMode()?.palette || {}) }; } catch (_) {}
  const styles = makeStyles(palette);
  const info = priceInfo(listing);
  const label = priceLabel(listing, t);
  const muted = !info.hasPrice && info.kind !== "free";
  const textStyle = [
    size === "detail" ? styles.detail : styles.card,
    muted && styles.muted,
    muted && size !== "detail" && styles.mutedCard,
    info.kind === "free" && styles.free,
    color ? { color } : null,
  ];
  // Numeric kinds roll digit-by-digit when the amount changes
  // (card refresh, detail update); words stay text. The container
  // carries the full label for screen readers.
  if (info.hasPrice && info.amount) {
    const cur = info.currency || t("ر.س");
    const periodMap = info.kind === "salary" ? SALARY_PERIOD_KEYS : SERVICE_PERIOD_KEYS;
    const periodKey = info.period
      && Object.prototype.hasOwnProperty.call(periodMap, info.period)
      ? periodMap[info.period] : null;
    return (
      <View testID={testID || `price-${info.kind}`} accessible
            accessibilityLabel={label}
            style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {info.kind === "service_from"
          ? <Text style={textStyle}>{t("يبدأ من")}</Text> : null}
        <AnimatedNumber value={info.amount} style={StyleSheet.flatten(textStyle)}
                        accessibilityLabel={label} />
        {info.amountMax ? (
          <>
            <Text style={textStyle}>–</Text>
            <AnimatedNumber value={info.amountMax}
                            style={StyleSheet.flatten(textStyle)}
                            accessibilityLabel={label} />
          </>
        ) : null}
        <Text style={textStyle}>{cur}</Text>
        {periodKey ? <Text style={textStyle}>{t(periodKey)}</Text> : null}
        {info.kind === "negotiable"
          ? <Text style={textStyle}>· {t("قابل للتفاوض")}</Text> : null}
      </View>
    );
  }
  return (
    <Text
      testID={testID || `price-${info.kind}`}
      style={textStyle}
      numberOfLines={1}
    >
      {label}
    </Text>
  );
}

const makeStyles = (palette) => StyleSheet.create({
  card: { fontSize: 20, fontFamily: font.headingFamily, fontWeight: "700", color: palette.text },
  detail: { fontSize: 26, fontFamily: font.headingFamily, fontWeight: "700", color: palette.text },
  muted: { fontWeight: "700", color: palette.textMuted },
  mutedCard: { fontSize: 14 },
  free: { color: palette.success },
});
