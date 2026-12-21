// Auction inside the listing detail screen (Phase 4 slice 4D-4):
// current bid, countdown, bid history, reserve-met indicator (reserve
// price itself never leaves the server), buy-now, inline bidding.
// Mirrors web AuctionPanel logic; mobile polls /auctions/{id}/state +
// bids every 4s while active (existing AuctionsScreen pattern).
import { useEffect, useState } from "react";
import { View, Text, TouchableOpacity, TextInput, StyleSheet, Alert } from "react-native";
import { Gavel, Clock, Users, Zap, ShieldCheck, ShieldAlert, BadgeCheck } from "lucide-react-native";
import api from "../api";
import { colors } from "../theme";
import { useI18n } from "../I18nContext";


const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const MAX_MONEY = 1e12;

export function plainAuctionIdOf(v) {
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
  return typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(v) ? v : null;
}

export function moneyOf(v) {
  let n = null;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && /^\d+(\.\d+)?$/.test(v.trim())) n = Number(v.trim());
  return n != null && Number.isFinite(n) && n >= 0 && n <= MAX_MONEY ? n : null;
}

export function auctionCurrencyOf(v) {
  return typeof v === "string" && v.trim() && v.trim().length <= 12
    && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : "ر.س"; // i18n-data: source key rendered via tr()/t() or test fixture
}

export function auctionBidsOf(bids) {
  if (!Array.isArray(bids)) return [];
  const seen = new Map();
  const rows = [];
  for (const b of bids) {
    if (!isRecord(b)) continue;
    const amount = moneyOf(b.amount);
    if (amount == null) continue;
    const id = plainAuctionIdOf(b.id);
    const base = id || "row";
    const occ = seen.get(base) || 0;
    seen.set(base, occ + 1);
    rows.push({
      key: `${base}-${occ}`,
      id,
      name: typeof b.bidder_name === "string" && b.bidder_name.trim()
        ? b.bidder_name : null,
      amount,
      verified: b.verified === true,
      kind: b.kind === "buy_now" ? "buy_now" : null,
    });
  }
  return rows;
}

export function auctionEndMsOf(v) {
  let ms = null;
  if (typeof v === "number" && Number.isFinite(v)) ms = v;
  else if (typeof v === "string" && v.trim()) ms = new Date(v).getTime();
  if (ms == null || !Number.isFinite(ms)) return null;
  // Reject absurd horizons (year 9999 etc.) instead of rendering huge day counts.
  if (Math.abs(ms - Date.now()) > 3660 * 86400e3) return null;
  return ms;
}

export function auctionRemainingMs(iso, now = Date.now()) {
  const end = auctionEndMsOf(iso);
  if (end == null || !Number.isFinite(now)) return null;
  return Math.max(0, end - now);
}

export function bidCountOf(v, fallback) {
  let n = null;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && /^\d+$/.test(v.trim())) n = Number(v.trim());
  return n != null && Number.isSafeInteger(n) && n >= 0 && n <= 1e9 ? n : fallback;
}

export function resolveAuctionView(listingProp, stateProp, bidsProp, now = Date.now()) {
  const listing = isRecord(listingProp) ? listingProp : {};
  const state = isRecord(stateProp) ? stateProp : {};
  const bidRows = auctionBidsOf(bidsProp);
  const starting = moneyOf(state.starting_bid) ?? moneyOf(listing.price) ?? 0;
  const topAmount = moneyOf(state.current_bid) ?? (bidRows[0]?.amount ?? 0);
  const minRaw = moneyOf(state.min_increment);
  const minIncrement = minRaw != null && minRaw > 0 ? minRaw : 1;
  const custom = isRecord(listing.custom_fields) ? listing.custom_fields : {};
  const endAt = [state.auction_end_at, listing.auction_end_at, custom.end_time]
    .find((v) => auctionEndMsOf(v) != null) ?? null;
  const endMs = auctionEndMsOf(endAt);
  return {
    listingId: plainAuctionIdOf(listing.id),
    currency: auctionCurrencyOf(listing.currency),
    starting,
    topAmount,
    current: topAmount || starting,
    bidCount: bidCountOf(state.bid_count, bidRows.length),
    minIncrement,
    minRequired: (topAmount || starting) + minIncrement,
    buyNow: moneyOf(state.buy_now_price) ?? 0,
    endAt,
    ended: state.ended === true || listing.status === "ended"
      || (endMs != null && endMs <= now),
    hasReserve: state.has_reserve === true,
    reserveMet: state.reserve_met === true,
    bidRows,
  };
}

export function bidAmountOf(amount, minRequired) {
  if (typeof amount !== "string" || !/^\d+(\.\d+)?$/.test(amount.trim())) return null;
  const val = Number(amount.trim());
  return Number.isFinite(val) && val <= MAX_MONEY
    && Number.isFinite(minRequired) && val >= minRequired ? val : null;
}

export function auctionErrorDetailOf(error, fallback) {
  const detail = isRecord(error) ? error.response?.data?.detail : null;
  return typeof detail === "string" && detail.trim() ? detail : fallback;
}

export function formatAuctionMoney(n, lang) {
  return (moneyOf(n) ?? 0).toLocaleString(lang === "ar" ? "ar-SA" : "en-US");
}

export default function AuctionPanelMobile({ listing: listingProp, user: userProp, isOwner: isOwnerProp, onLogin, onLayout }) {
  const { t, lang } = useI18n();
  const listing = isRecord(listingProp) ? listingProp : {};
  const user = isRecord(userProp) ? userProp : null;
  const isOwner = isOwnerProp === true;
  const [state, setState] = useState(
    isRecord(listing.auction_state) ? listing.auction_state : {});
  const [bids, setBids] = useState([]);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const view = resolveAuctionView(listing, state, bids);
  const { listingId, currency, starting, topAmount, current, bidCount,
    minIncrement, minRequired, buyNow, endAt, ended, bidRows } = view;
  const fmt = (n) => formatAuctionMoney(n, lang);

  useEffect(() => {
    let alive = true;
    if (!listingId) return () => { alive = false; };
    const load = () => {
      api.get(`/auctions/${listingId}/state`)
        .then(({ data }) => { if (alive && isRecord(data)) setState(data); })
        .catch(() => {});
      api.get(`/auctions/${listingId}/bids`)
        .then(({ data }) => { if (alive) setBids(Array.isArray(data) ? data : []); })
        .catch(() => {});
    };
    load();
    if (ended) return () => { alive = false; };
    const timer = setInterval(load, 4000);
    return () => { alive = false; clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listingId, ended]);

  const submitBid = async () => {
    if (!user) { if (typeof onLogin === "function") onLogin(); return; }
    if (!listingId) return;
    const val = bidAmountOf(amount, minRequired);
    if (val == null) {
      Alert.alert(t("تنبيه"), `${t("الحد الأدنى للمزايدة")}: ${fmt(minRequired)} (${t("زيادة لا تقل عن")} ${fmt(minIncrement)})`);
      return;
    }
    setBusy(true); setNotice("");
    try {
      await api.post(`/auctions/${listingId}/bid`, { amount: val });
      setAmount("");
      setNotice(t("تم إيداع مزايدتك — أنت الأعلى الآن"));
      const { data } = await api.get(`/auctions/${listingId}/state`);
      if (isRecord(data)) setState(data);
    } catch (e) {
      Alert.alert(t("تنبيه"), auctionErrorDetailOf(e, t("تعذر إيداع المزايدة")));
    } finally { setBusy(false); }
  };

  const submitBuyNow = () => {
    if (!user) { if (typeof onLogin === "function") onLogin(); return; }
    if (!listingId) return;
    Alert.alert(
      t("اشتر الآن"),
      `${t("شراء فوري بسعر")} ${fmt(buyNow)} ${currency}؟ ${t("سيُنهي هذا المزاد فورًا وتتفق مع البائع على الدفع مباشرة.")}`,
      [
        { text: t("إلغاء"), style: "cancel" },
        {
          text: t("اشتر الآن"),
          onPress: async () => {
            setBusy(true); setNotice("");
            try {
              await api.post(`/auctions/${listingId}/buy-now`);
              setState((s) => ({ ...s, ended: true, current_bid: buyNow }));
              setNotice(t("مبروك! اشتريت بسعر الشراء الفوري — تواصل مع البائع لإتمام البيع مباشرة"));
            } catch (e) {
              Alert.alert(t("تنبيه"), auctionErrorDetailOf(e, t("تعذر الشراء الفوري")));
            } finally { setBusy(false); }
          },
        },
      ]);
  };

  return (
    <View style={styles.panel} testID="auction-panel" onLayout={typeof onLayout === "function" ? onLayout : undefined}>
      <View style={styles.headRow}>
        <Gavel size={18} color={colors.accent} />
        <Text style={styles.title}>{t("المزاد")}</Text>
      </View>
      <View style={styles.topBox}>
        <View>
          <Text style={styles.muted}>
            {ended ? t("السعر النهائي") : topAmount ? t("أعلى مزايدة") : t("السعر الابتدائي")}
          </Text>
          <Text style={styles.current} testID="auction-current-bid">
            {fmt(current)} <Text style={styles.currency}>{currency}</Text>
          </Text>
          {starting > 0 && topAmount > 0 && (
            <Text style={styles.muted}>{t("بدأ من")} {fmt(starting)} {currency}</Text>
          )}
        </View>
        <View style={{ alignItems: "flex-end", gap: 4 }}>
          <View style={styles.countRow}>
            <Users size={14} color={colors.textMuted} />
            <Text style={styles.countText} testID="auction-bid-count">{bidCount} {t("مزايدة")}</Text>
          </View>
          {!ended && <AuctionCountdown iso={endAt} />}
        </View>
      </View>

      {view.hasReserve && !ended && (
        <View style={styles.reserveRow} testID="auction-reserve">
          {view.reserveMet
            ? <ShieldCheck size={15} color="#059669" />
            : <ShieldAlert size={15} color="#D97706" />}
          <Text style={[styles.reserveText, { color: view.reserveMet ? "#059669" : "#D97706" }]}>
            {view.reserveMet ? t("تم بلوغ السعر الاحتياطي") : t("لم يُبلغ السعر الاحتياطي بعد")}
          </Text>
        </View>
      )}

      {ended ? (
        <View style={styles.endedBox} testID="auction-ended">
          <Text style={styles.endedText}>
            {t("انتهى المزاد")}
            {topAmount > 0 ? ` — ${t("أعلى مزايدة")} ${fmt(topAmount)} ${currency}` : ""}
          </Text>
        </View>
      ) : isOwner ? (
        <Text style={[styles.muted, { textAlign: "center" }]}>
          {t("هذا مزادك — تابع المزايدات هنا مباشرة")}
        </Text>
      ) : (
        <>
          <Text style={styles.label}>
            {t("مبلغ المزايدة")} <Text style={styles.muted}>({t("الحد الأدنى")}: {fmt(minRequired)} {currency})</Text>
          </Text>
          <View style={styles.bidRow}>
            <TextInput
              value={amount}
              onChangeText={setAmount}
              keyboardType="numeric"
              placeholder={String(minRequired)}
              placeholderTextColor={colors.textMuted}
              style={styles.bidInput}
              testID="auction-bid-amount"
            />
            <TouchableOpacity
              onPress={submitBid}
              disabled={busy || !amount}
              style={[styles.bidBtn, (busy || !amount) && { opacity: 0.5 }]}
              testID="auction-bid-submit"
            >
              <Gavel size={15} color="#fff" />
              <Text style={styles.bidBtnText}>{busy ? t("جاري الإيداع...") : t("زايد الآن")}</Text>
            </TouchableOpacity>
          </View>
          {buyNow > 0 && topAmount < buyNow && (
            <TouchableOpacity
              onPress={submitBuyNow}
              disabled={busy}
              style={[styles.buyNowBtn, busy && { opacity: 0.5 }]}
              testID="auction-buy-now"
            >
              <Zap size={15} color="#fff" />
              <Text style={styles.bidBtnText}>{t("اشتر الآن")} — {fmt(buyNow)} {currency}</Text>
            </TouchableOpacity>
          )}
        </>
      )}
      {!!notice && <Text style={styles.notice} testID="auction-notice">{notice}</Text>}

      {bidRows.length > 0 && (
        <View style={{ marginTop: 12 }}>
          <Text style={styles.label}>{t("تاريخ المزايدات")}</Text>
          {bidRows.slice(0, 20).map((b, i) => (
            <View key={b.key} style={[styles.bidHistoryRow, i === 0 && styles.bidHistoryTop]}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Text style={styles.bidName}>{b.name || t("مستخدم")}</Text>
                {b.verified && <BadgeCheck size={14} color={colors.primary} />}
                {i === 0 && <Text style={{ color: colors.primary, fontWeight: "800" }}>{t("(الأعلى)")}</Text>}
                {b.kind === "buy_now" && <><Zap size={14} color={colors.accent} /><Text style={{ color: colors.accent, fontWeight: "800" }}>{t("شراء فوري")}</Text></>}
              </View>
              <Text style={styles.bidAmount}>{fmt(b.amount)} {currency}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

function AuctionCountdown({ iso }) {
  const { t } = useI18n();
  const [remaining, setRemaining] = useState(() => auctionRemainingMs(iso));
  useEffect(() => {
    if (auctionEndMsOf(iso) == null) { setRemaining(null); return undefined; }
    const tick = () => setRemaining(auctionRemainingMs(iso));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [iso]);
  if (remaining == null) return null;
  const totalSeconds = Math.floor(remaining / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  return (
    <View style={styles.countRow}>
      <Clock size={13} color={remaining && remaining < 3600e3 ? "#DC2626" : colors.textMuted} />
      <Text style={[styles.countText, remaining && remaining < 3600e3 && { color: "#DC2626" }]} testID="auction-countdown">
        {remaining
          ? `${t("متبقي")} ${days} ${t("ي")} ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
          : t("انتهى المزاد")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    backgroundColor: colors.surfaceCard,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.accent,
    padding: 14,
    marginTop: 14,
  },
  headRow: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 10 },
  title: { fontSize: 16, fontWeight: "900", color: colors.text },
  topBox: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: 14,
    padding: 12,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-end",
    marginBottom: 10,
  },
  muted: { fontSize: 11, color: colors.textMuted, fontWeight: "600" },
  current: { fontSize: 26, fontWeight: "900", color: colors.accent },
  currency: { fontSize: 11, fontWeight: "700" },
  countRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  countText: { fontSize: 12, fontWeight: "800", color: colors.text },
  reserveRow: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 10 },
  reserveText: { fontSize: 12, fontWeight: "800" },
  endedBox: {
    backgroundColor: "rgba(51,65,85,0.08)",
    borderRadius: 14,
    padding: 12,
    alignItems: "center",
  },
  endedText: { fontSize: 14, fontWeight: "900", color: colors.text, textAlign: "center" },
  label: { fontSize: 12, fontWeight: "800", color: colors.text, marginBottom: 6 },
  bidRow: { flexDirection: "row", gap: 8 },
  bidInput: {
    flex: 1,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 15,
    fontWeight: "800",
    color: colors.text,
  },
  bidBtn: {
    backgroundColor: colors.primary,
    borderRadius: 12,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  buyNowBtn: {
    backgroundColor: colors.accent,
    borderRadius: 12,
    paddingVertical: 12,
    marginTop: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  bidBtnText: { color: "#fff", fontSize: 13, fontWeight: "900" },
  notice: { fontSize: 12, fontWeight: "800", color: "#059669", marginTop: 8 },
  bidHistoryRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: colors.surfaceElevated,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 6,
  },
  bidHistoryTop: { borderWidth: 1, borderColor: colors.primary },
  bidName: { fontSize: 12, color: colors.text, fontWeight: "600" },
  bidAmount: { fontSize: 13, fontWeight: "900", color: colors.text },
});
