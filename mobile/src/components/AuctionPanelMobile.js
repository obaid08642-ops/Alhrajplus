// Auction inside the listing detail screen (Phase 4 slice 4D-4):
// current bid, countdown, bid history, reserve-met indicator (reserve
// price itself never leaves the server), buy-now, inline bidding.
// Mirrors web AuctionPanel logic; rides the AuctionDO socket
// (useAuctionLive) with the 4s bids poll as socket-down fallback.
import { useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import { toLatinDigits } from "../latinDigits";
import { bidSummary, confirmWith, auctionPollMs } from "../bidGuard";
import { View, Text, TouchableOpacity, TextInput, StyleSheet, AppState } from "react-native";
import { Gavel, Clock, Users, Zap, ShieldCheck, ShieldAlert, BadgeCheck } from "lucide-react-native";
import api from "../api";
import { colors } from "../theme";
import { useI18n } from "../I18nContext";
import ReportDialogMobile from "./ReportDialogMobile";
import { useThemeMode } from "../ThemeContext";
import { AnimatedNumber } from "./ui/motion";
import { isDemoListing } from "../demoListing";
import { DemoListingBadgeMobile } from "./DemoListingBadgeMobile";
import { useAuctionLive } from "../useAuctionLive";


const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
function field(obj, key) {
  try { return obj?.[key]; } catch (_) { return undefined; }
}
function plainCopyOf(v) {
  const rec = isRecord(v) ? v : {};
  const out = {};
  let keys = [];
  try { keys = Object.keys(rec).slice(0, 200); } catch (_) { keys = []; }
  for (const key of keys) out[key] = field(rec, key);
  return out;
}
function textOf(v, max = 500) {
  if (typeof v === "string") return v.slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
  return "";
}
function tOf(tRaw) {
  return (v) => {
    try {
      const r = typeof tRaw === "function" ? tRaw(v) : v;
      return typeof r === "string" ? r : textOf(v, 500);
    } catch (_) { return textOf(v, 500); }
  };
}
function callOf(fn, ...args) {
  try { return typeof fn === "function" ? fn(...args) : undefined; }
  catch (_) { return undefined; }
}
const safeColors = plainCopyOf(colors);
const MAX_MONEY = 1e12;

export function plainAuctionIdOf(v) {
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return String(v);
  return typeof v === "string" && v.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(v) ? v : null;
}

export function moneyOf(v) {
  let n = null;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && v.trim().length <= 20 && /^\d+(\.\d+)?$/.test(v.trim())) n = Number(v.trim());
  return n != null && Number.isFinite(n) && n >= 0 && n <= MAX_MONEY ? n : null;
}

// Server contract: money travels as integer minor units with major
// aliases kept. Minor factor is the LISTING market's ISO exponent:
// KWD/BHD/OMR x1000, the rest x100 (never the viewer's market).
export function minorFactorOf(record) {
  const r = isRecord(record) ? record : {};
  for (const k of ["country_code", "currency_code", "currency"]) {
    const code = typeof r[k] === "string" ? r[k].trim().toUpperCase() : "";
    if (["KW", "BH", "OM", "KWD", "BHD", "OMR"].includes(code)) return 1000;
    if (["SA", "AE", "QA", "EG", "SAR", "AED", "QAR", "EGP"].includes(code)) return 100;
  }
  return 100;
}
export function minorOf(v) {
  let n = null;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && v.trim().length <= 20 && /^\d+$/.test(v.trim())) n = Number(v.trim());
  return n != null && Number.isSafeInteger(n) && n >= 0 && n <= MAX_MONEY * 1000 ? n : null;
}

export function majorOfMinor(v, factor = 100) {
  const minor = minorOf(v);
  return minor == null ? null : minor / (factor === 1000 ? 1000 : 100);
}

let clientBidSeq = 0;
export function clientBidIdOf(prefix = "bid") {
  clientBidSeq = (clientBidSeq + 1) % 1e9;
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${clientBidSeq.toString(36)}-${rand}`;
}

export function auctionCurrencyOf(v) {
  return typeof v === "string" && v.trim() && v.trim().length <= 12
    && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : "ر.س"; // i18n-data: source key rendered via tr()/t() or test fixture
}

export function auctionBidsOf(bids, factor = 100) {
  if (!Array.isArray(bids)) return [];
  const seen = new Map();
  const rows = [];
  for (const b of bids) {
    if (!isRecord(b)) continue;
    // amount is major; amount_minor is the canonical minor value.
    const amount = moneyOf(b.amount) ?? majorOfMinor(b.amount_minor, factor);
    if (amount == null) continue;
    const id = plainAuctionIdOf(b.id);
    const seq = minorOf(b.seq);
    const base = id || (seq != null ? `seq-${seq}` : "row");
    const occ = seen.get(base) || 0;
    seen.set(base, occ + 1);
    rows.push({
      key: `${base}-${occ}`,
      id,
      seq,
      name: typeof b.bidder_name === "string" && b.bidder_name.trim()
        ? b.bidder_name.trim().slice(0, 80) : null,
      amount,
      verified: b.verified === true,
      kind: b.kind === "buy_now" ? "buy_now" : null,
      createdAt: typeof b.created_at === "string" ? b.created_at.slice(0, 64) : null,
    });
  }
  // Highest first: by server sequence when present, else keep server order.
  if (rows.some((r) => r.seq != null)) {
    rows.sort((a, b) => (b.seq ?? -1) - (a.seq ?? -1));
  }
  return rows;
}

// GET /auctions/{listingId}/bids -> { auction, bids: [...] } (legacy: bare array).
export function auctionBidsPayloadOf(data) {
  if (Array.isArray(data)) return { auction: null, bids: data.slice(0, 500) };
  if (!isRecord(data)) return { auction: null, bids: [] };
  const auction = isRecord(data.auction) ? plainCopyOf(data.auction)
    : isRecord(data.auction_state) ? plainCopyOf(data.auction_state) : null;
  return { auction, bids: Array.isArray(data.bids) ? data.bids.slice(0, 500) : [] };
}

export function auctionEndMsOf(v) {
  let ms = null;
  if (typeof v === "number" && Number.isFinite(v)) {
    // Contract ends_at is epoch ms; tolerate epoch seconds from aliases.
    ms = v > 1e9 && v < 1e11 ? v * 1000 : v;
  } else if (typeof v === "string" && /^\d{12,}$/.test(v.trim())) ms = Number(v.trim());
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
  else if (typeof v === "string" && v.trim().length <= 12 && /^\d+$/.test(v.trim())) n = Number(v.trim());
  const safeFallback = Number.isSafeInteger(fallback) && fallback >= 0 && fallback <= 1e9 ? fallback : 0;
  return n != null && Number.isSafeInteger(n) && n >= 0 && n <= 1e9 ? n : safeFallback;
}

const ENDED_STATUSES = ["ended", "cancelled", "canceled", "closed", "sold", "completed"];

export function resolveAuctionView(listingProp, stateProp, bidsProp, nowRaw = Date.now()) {
  const now = Number.isFinite(nowRaw) ? nowRaw : Date.now();
  const listing = isRecord(listingProp) ? listingProp : {};
  const state = isRecord(stateProp) ? stateProp : {};
  // Detail payloads nest the same state under listing.auction_state;
  // active-list rows carry the *_minor fields at the top level.
  const nested = isRecord(listing.auction_state) ? listing.auction_state : {};
  const minorFactor = minorFactorOf(listing.country_code || listing.currency_code
    ? listing : (state.country_code || state.currency_code ? state : nested));
  const bidRows = auctionBidsOf(bidsProp, minorFactor);
  const pick = (...vals) => vals.find((v) => v != null) ?? null;
  const starting = pick(
    majorOfMinor(state.start_price_minor, minorFactor), majorOfMinor(nested.start_price_minor, minorFactor),
    majorOfMinor(listing.start_price_minor, minorFactor),
    moneyOf(state.starting_bid), moneyOf(nested.starting_bid),
    moneyOf(listing.price)) ?? 0;
  const bidCount = bidCountOf(
    pick(state.bid_count, nested.bid_count, listing.bid_count), bidRows.length);
  const rawCurrent = pick(
    majorOfMinor(state.current_price_minor, minorFactor), majorOfMinor(nested.current_price_minor, minorFactor),
    majorOfMinor(listing.current_price_minor, minorFactor),
    moneyOf(state.current_bid), moneyOf(nested.current_bid));
  // current_price_minor equals the start price before any bid; only a
  // real bid (count/rows, or a price above start) makes it the top bid.
  const topAmount = rawCurrent != null
    && (bidCount > 0 || bidRows.length > 0 || rawCurrent > starting)
    ? rawCurrent : (bidRows[0]?.amount ?? 0);
  const minRaw = pick(
    majorOfMinor(state.min_increment_minor, minorFactor), majorOfMinor(nested.min_increment_minor, minorFactor),
    majorOfMinor(listing.min_increment_minor, minorFactor),
    moneyOf(state.min_increment), moneyOf(nested.min_increment));
  const minIncrement = minRaw != null && minRaw > 0 ? minRaw : 1;
  const custom = isRecord(listing.custom_fields) ? listing.custom_fields : {};
  const endAt = [state.auction_end_at, state.ends_at,
    nested.auction_end_at, nested.ends_at,
    listing.auction_end_at, listing.ends_at, custom.end_time]
    .find((v) => auctionEndMsOf(v) != null) ?? null;
  const endMs = auctionEndMsOf(endAt);
  const status = [state.status, nested.status, listing.status]
    .find((v) => typeof v === "string" && v.trim())?.trim().toLowerCase() ?? null;
  const cancelled = status === "cancelled" || status === "canceled";
  return {
    listingId: plainAuctionIdOf(listing.id) ?? plainAuctionIdOf(listing.listing_id),
    currency: auctionCurrencyOf(pick(
      listing.currency_code, state.currency_code, nested.currency_code, listing.currency)),
    starting,
    topAmount,
    current: topAmount || starting,
    bidCount,
    minIncrement,
    minRequired: Math.min(MAX_MONEY, (topAmount || starting) + minIncrement),
    buyNow: pick(
      majorOfMinor(state.buy_now_price_minor, minorFactor), majorOfMinor(nested.buy_now_price_minor, minorFactor),
      majorOfMinor(listing.buy_now_price_minor, minorFactor),
      moneyOf(state.buy_now_price), moneyOf(nested.buy_now_price)) ?? 0,
    endAt,
    status,
    cancelled,
    ended: state.ended === true || nested.ended === true
      || ENDED_STATUSES.includes(status)
      || (endMs != null && endMs <= now),
    hasReserve: state.has_reserve === true || nested.has_reserve === true,
    reserveMet: state.reserve_met === true || nested.reserve_met === true,
    bidRows,
    minorFactor,
  };
}

export function bidAmountOf(amount, minRequired) {
  if (typeof amount !== "string" || amount.trim().length > 20 || !/^\d+(\.\d+)?$/.test(amount.trim())) return null;
  const val = Number(amount.trim());
  return Number.isFinite(val) && val <= MAX_MONEY
    && Number.isFinite(minRequired) && val >= minRequired ? val : null;
}

export function auctionErrorDetailOf(error, fallback) {
  const detail = field(field(field(error, "response"), "data"), "detail");
  const clean = typeof detail === "string"
    ? detail.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 300) : "";
  return clean || textOf(fallback, 300);
}

export function formatAuctionMoney(n, lang) {
  return (moneyOf(n) ?? 0).toLocaleString(lang === "ar" ? "ar-SA" : "en-US");
}

export default function AuctionPanelMobile(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const safeProps = plainCopyOf(props);
  const onLogin = field(safeProps, "onLogin");
  const onLayout = field(safeProps, "onLayout");
  const i18n = useI18n();
  const t = tOf(field(i18n, "t"));
  const rawLang = textOf(field(i18n, "lang"), 16);
  const lang = /^[A-Za-z-]{2,16}$/.test(rawLang) ? rawLang : "ar";
  const listing = plainCopyOf(field(safeProps, "listing"));
  const user = isRecord(field(safeProps, "user")) ? plainCopyOf(field(safeProps, "user")) : null;
  const isOwner = field(safeProps, "isOwner") === true;
  // Sample auction (is_demo=1): bidding/buy-now stay visible but
  // disabled with explicit text; handlers refuse before any POST.
  const isDemo = isDemoListing(listing);
  const aliveRef = useRef(true);
  const busyRef = useRef(false); // double-tap bid guard
  const pollSeqRef = useRef(0);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);
  const [state, setState] = useState(
    plainCopyOf(field(listing, "auction_state")));
  const [bids, setBids] = useState([]);
  const initialAmount = typeof field(safeProps, "initialAmount") === "string"
    && /^\d{1,13}(\.\d{1,2})?$/.test(field(safeProps, "initialAmount"))
    ? field(safeProps, "initialAmount") : "";
  const [amount, setAmount] = useState(initialAmount);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [convoId, setConvoId] = useState("");
  const [reportOpen, setReportOpen] = useState(false);

  const view = resolveAuctionView(listing, state, bids);
  const { listingId, currency, starting, topAmount, current, bidCount,
    minIncrement, minRequired, buyNow, endAt, ended, bidRows } = view;
  const fmt = (n) => formatAuctionMoney(n, lang);

  // One poll of the bids endpoint carries both the auction state
  // ({auction}) and the masked bid history ({bids}) in the new contract.
  const refresh = () => {
    if (!listingId) return Promise.resolve();
    // 4s bids poll must not spend requests while backgrounded
    // (manual refreshes after a bid happen in the foreground).
    if (AppState.currentState !== "active") return Promise.resolve();
    const seq = ++pollSeqRef.current; // sequence race guard: stale poll never overwrites newer
    return api.get(`/auctions/${encodeURIComponent(listingId)}/bids`, { retry: false })
      .then((res) => {
        if (!aliveRef.current || pollSeqRef.current !== seq) return;
        const { auction, bids: rows } = auctionBidsPayloadOf(field(res, "data"));
        if (auction) setState(auction);
        setBids(rows);
      })
      .catch(() => {});
  };

  // AuctionDO socket (web parity): while connected, server frames
  // tick lastEventAt and refresh once per event; the 4s poll is
  // only the socket-down/guest fallback, slowed to 30s safety.
  const live = useAuctionLive(listingId, !!user && !ended && !isDemo);
  useEffect(() => {
    if (!listingId) return undefined;
    refresh();
    if (ended) return undefined;
    const timer = setInterval(refresh, auctionPollMs(live.connected, endAt));
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listingId, ended, live.connected, live.lastEventAt]);

  // Mutation responses may carry the fresh state as {auction} /
  // {auction_state} / a bare state object; apply it when present.
  const applyResponseState = (res) => {
    const data = field(res, "data");
    if (!isRecord(data)) return;
    const next = isRecord(field(data, "auction")) ? field(data, "auction")
      : isRecord(field(data, "auction_state")) ? field(data, "auction_state")
      : (field(data, "current_price_minor") != null
        || field(data, "current_bid") != null
        || typeof field(data, "status") === "string") ? data : null;
    if (next) setState(plainCopyOf(next));
  };

  const submitBid = async () => { // double-tap bid guard
    if (isDemo) return; // sample: no bids, ever
    if (busyRef.current) return;
    if (!user) { callOf(onLogin, amount, "bid"); return; }
    if (!listingId || ended || isOwner) return;
    const val = bidAmountOf(amount, minRequired);
    if (val == null) {
      showFeedback(t("تنبيه"), `${t("الحد الأدنى للمزايدة")}: ${fmt(minRequired)} (${t("زيادة لا تقل عن")} ${fmt(minIncrement)})`);
      return;
    }
    const amountMinor = Math.round(val * view.minorFactor);
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0
      || amountMinor < Math.round(minRequired * view.minorFactor)) {
      showFeedback(t("تنبيه"), `${t("الحد الأدنى للمزايدة")}: ${fmt(minRequired)} (${t("زيادة لا تقل عن")} ${fmt(minIncrement)})`);
      return;
    }
    // P4: summary confirmation + >=10x extra-zero guard.
    const summary = bidSummary({ amount: val, current, starting, minRequired });
    const summaryText = `${t("المزايدة على")} ${textOf(field(listing, "title"), 200)}\n`
      + `${t("مبلغ المزايدة")}: ${fmt(val)} ${t(currency)}\n`
      + `${topAmount ? t("أعلى مزايدة") : t("السعر الابتدائي")}: ${fmt(current)} ${t(currency)}`;
    if (!await confirmWith(showFeedback, t, t("أكد المزايدة"), summaryText, t("أكد المزايدة"))) return;
    if (summary.tenfold && !await confirmWith(showFeedback, t, t("تنبيه"),
      `${t("تنبيه: مبلغك عشرة أضعاف السعر الحالي أو أكثر — تحقق من صفر زائد")}\n${t("مبلغ المزايدة")}: ${fmt(val)} ${t(currency)}`,
      t("أكد المزايدة"))) return;
    busyRef.current = true;
    setBusy(true); setNotice("");
    try {
      const res = await api.post(`/auctions/${encodeURIComponent(listingId)}/bid`, {
        amount_minor: amountMinor,
        client_bid_id: clientBidIdOf("bid"),
      });
      if (!aliveRef.current) return;
      setAmount("");
      setNotice(t("تم إيداع مزايدتك — أنت الأعلى الآن"));
      applyResponseState(res);
      refresh();
    } catch (e) {
      if (aliveRef.current) showFeedback(t("تنبيه"), auctionErrorDetailOf(e, t("تعذر إيداع المزايدة")));
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };

  const submitBuyNow = () => { // double-tap buy-now guard
    if (isDemo) return; // sample: no buy-now, ever
    if (busyRef.current) return;
    if (!user) { callOf(onLogin, "", "bid"); return; }
    if (!listingId || ended || isOwner || !(buyNow > 0) || topAmount >= buyNow) return;
    showFeedback(
      t("اشتر الآن"),
      `${t("شراء فوري بسعر")} ${fmt(buyNow)} ${t(currency)}؟ ${t("سيُنهي هذا المزاد فورًا وتتفق مع البائع على الدفع مباشرة.")}`,
      [
        { text: t("إلغاء"), style: "cancel" },
        {
          text: t("اشتر الآن"),
          onPress: async () => {
            if (busyRef.current) return;
            busyRef.current = true;
            setBusy(true); setNotice("");
            try {
              const res = await api.post(
                `/auctions/${encodeURIComponent(listingId)}/buy-now`,
                { client_bid_id: clientBidIdOf("buy-now") });
              if (!aliveRef.current) return;
              setState((prev) => ({ ...plainCopyOf(prev), ended: true,
                current_bid: buyNow, current_price_minor: Math.round(buyNow * view.minorFactor) }));
              applyResponseState(res);
              const cid = field(field(res, "data"), "conversation_id");
              if (typeof cid === "string" && cid) setConvoId(cid);
              setNotice(t("مبروك! اشتريت بسعر الشراء الفوري — تواصل مع البائع لإتمام البيع مباشرة"));
              refresh();
            } catch (e) {
              if (aliveRef.current) showFeedback(t("تنبيه"), auctionErrorDetailOf(e, t("تعذر الشراء الفوري")));
            } finally {
              busyRef.current = false;
              if (aliveRef.current) setBusy(false);
            }
          },
        },
      ]);
  };

  // Owner: cancel only before the first bid; relist once ended.
  // Non-owner: report. All free, no payment anywhere.
  const runAction = async (path, body, doneNotice, failNotice, optimistic) => {
    if (busyRef.current || !listingId) return false;
    busyRef.current = true;
    setBusy(true); setNotice("");
    try {
      const res = await api.post(`/auctions/${encodeURIComponent(listingId)}/${path}`, body);
      if (!aliveRef.current) return true;
      if (optimistic) setState((prev) => ({ ...plainCopyOf(prev), ...optimistic }));
      applyResponseState(res);
      setNotice(doneNotice);
      refresh();
      return true;
    } catch (e) {
      if (aliveRef.current) showFeedback(t("تنبيه"), auctionErrorDetailOf(e, failNotice));
      return false;
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };

  const submitCancel = () => {
    if (busyRef.current || !isOwner || ended || bidCount > 0 || bidRows.length > 0) return;
    showFeedback(t("إلغاء المزاد"), t("سيتم إلغاء هذا المزاد. متابعة؟"), [
      { text: t("إلغاء"), style: "cancel" },
      { text: t("إلغاء المزاد"), style: "destructive",
        onPress: () => runAction("cancel", {}, t("تم إلغاء المزاد"),
          t("تعذر إلغاء المزاد"), { ended: true, status: "cancelled" }) },
    ]);
  };

  const submitRelist = () => {
    if (busyRef.current || !isOwner || !ended) return;
    showFeedback(t("إعادة إدراج المزاد"), t("سيتم إعادة إدراج هذا المزاد. متابعة؟"), [
      { text: t("إلغاء"), style: "cancel" },
      { text: t("إعادة إدراج المزاد"),
        onPress: () => runAction("relist", {}, t("تمت إعادة إدراج المزاد"),
          t("تعذر إعادة إدراج المزاد"), null) },
    ]);
  };

  const submitReport = () => {
    if (busyRef.current || isOwner) return;
    if (!user) { callOf(onLogin, "", "report"); return; }
    setReportOpen(true);
  };

  const reportBtn = !isOwner ? (
    <TouchableOpacity
      onPress={submitReport}
      accessibilityRole="button" accessibilityLabel={t("إبلاغ")}
      accessibilityState={{ disabled: busy, busy }}
      disabled={busy}
      style={[styles.secondaryBtn, busy && { opacity: 0.5 }]}
      testID="auction-report"
    >
      <Text style={styles.secondaryBtnText}>{t("إبلاغ")}</Text>
    </TouchableOpacity>
  ) : null;

  return (
    <View style={styles.panel} testID="auction-panel" onLayout={typeof onLayout === "function" ? onLayout : undefined}>
      <ReportDialogMobile visible={reportOpen}
        contextPreview={typeof field(listing, "title") === "string" ? field(listing, "title") : ""}
        title={t("الإبلاغ عن الإعلان")} initialReason="scam"
        onClose={() => setReportOpen(false)}
        onSubmit={async (reason, details) => {
          const ok = await runAction("report", { reason, details },
            t("تم استلام بلاغك"), t("تعذر إرسال البلاغ"), null);
          if (!ok) throw new Error("auction_report_failed");
        }} />
      <View style={styles.headRow}>
        <Gavel size={20} color={field(safeColors, "accent")} />
        <Text style={styles.title}>{t("المزاد")}</Text>
      </View>
      <DemoListingBadgeMobile listing={listing} />
      <View style={styles.topBox}>
        <View>
          <Text style={styles.muted}>
            {ended ? t("السعر النهائي") : topAmount ? t("أعلى مزايدة") : t("السعر الابتدائي")}
          </Text>
          <View testID="auction-current-bid" accessible
                accessibilityLabel={`${fmt(current)} ${t(currency)}`}
                style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <AnimatedNumber value={current} format={fmt} style={styles.current}
                            accessibilityLabel={`${fmt(current)} ${t(currency)}`} />
            <Text style={[styles.currency, { color: field(safeColors, "accent") }]}>{t(currency)}</Text>
          </View>
          {starting > 0 && topAmount > 0 && (
            <Text style={styles.muted}>{t("بدأ من")} {fmt(starting)} {t(currency)}</Text>
          )}
        </View>
        <View style={{ alignItems: "flex-end", gap: 4 }}>
          <View style={styles.countRow}>
            <Users size={16} color={field(safeColors, "textMuted")} />
            <View testID="auction-bid-count" accessible
                  accessibilityLabel={`${bidCount} ${t("مزايدة")}`}
                  style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <AnimatedNumber value={bidCount} style={styles.countText}
                              accessibilityLabel={`${bidCount} ${t("مزايدة")}`} />
              <Text style={styles.countText}>{t("مزايدة")}</Text>
            </View>
          </View>
          {!ended && <AuctionCountdown iso={endAt} />}
        </View>
      </View>

      {view.hasReserve && !ended && (
        <View style={styles.reserveRow} testID="auction-reserve">
          {view.reserveMet
            ? <ShieldCheck size={18} color={palette.success} />
            : <ShieldAlert size={18} color={palette.warning} />}
          <Text style={[styles.reserveText, { color: view.reserveMet ? palette.success : palette.warning }]}>
            {view.reserveMet ? t("تم بلوغ السعر الاحتياطي") : t("لم يُبلغ السعر الاحتياطي بعد")}
          </Text>
        </View>
      )}

      {ended ? (
        <>
          <View style={styles.endedBox} testID="auction-ended">
            <Text style={styles.endedText}>
              {view.cancelled ? t("تم إلغاء المزاد") : t("انتهى المزاد")}
              {topAmount > 0 ? ` — ${t("أعلى مزايدة")} ${fmt(topAmount)} ${t(currency)}` : ""}
            </Text>
          </View>
          {isOwner ? (
            <TouchableOpacity
              onPress={submitRelist}
              accessibilityRole="button" accessibilityLabel={t("إعادة إدراج المزاد")}
              accessibilityState={{ disabled: busy, busy }}
              disabled={busy}
              style={[styles.secondaryBtn, busy && { opacity: 0.5 }]}
              testID="auction-relist"
            >
              <Text style={styles.secondaryBtnText}>{t("إعادة إدراج المزاد")}</Text>
            </TouchableOpacity>
          ) : reportBtn}
        </>
      ) : isOwner ? (
        <>
          <Text style={[styles.muted, { textAlign: "center" }]}>
            {t("هذا مزادك — تابع المزايدات هنا مباشرة")}
          </Text>
          {bidCount === 0 && bidRows.length === 0 && (
            <TouchableOpacity
              onPress={submitCancel}
              accessibilityRole="button" accessibilityLabel={t("إلغاء المزاد")}
              accessibilityState={{ disabled: busy, busy }}
              disabled={busy}
              style={[styles.secondaryBtn, busy && { opacity: 0.5 }]}
              testID="auction-cancel"
            >
              <Text style={[styles.secondaryBtnText, { color: palette.danger }]}>{t("إلغاء المزاد")}</Text>
            </TouchableOpacity>
          )}
        </>
      ) : isDemo ? (
        <>
          <TouchableOpacity
            disabled
            accessibilityRole="button" accessibilityState={{ disabled: true }}
            accessibilityLabel={t("المزايدة غير متاحة لإعلان العيّنة")}
            style={[styles.buyNowBtn, { backgroundColor: field(safeColors, "surfaceElevated"), opacity: 0.85 }]}
            testID="auction-bid-demo-disabled"
          >
            <Gavel size={18} color={field(safeColors, "textMuted")} />
            <Text style={[styles.bidBtnText, { color: field(safeColors, "textMuted") }]}>{t("المزايدة غير متاحة لإعلان العيّنة")}</Text>
          </TouchableOpacity>
          {reportBtn}
        </>
      ) : (
        <>
          <Text style={styles.label}>
            {t("مبلغ المزايدة")} <Text style={styles.muted}>({t("الحد الأدنى")}: {fmt(minRequired)} {t(currency)})</Text>
          </Text>
          <View style={styles.bidRow}>
            <TextInput
              value={textOf(amount, 20)}
              onChangeText={(v) => setAmount(toLatinDigits(textOf(v, 20)).replace(/[^0-9.]/g, ""))}
              maxLength={20}
              accessibilityLabel={t("مبلغ المزايدة")}
              keyboardType="numeric"
              placeholder={String(minRequired)}
              placeholderTextColor={field(safeColors, "textMuted")}
              style={styles.bidInput}
              testID="auction-bid-amount"
            />
            <TouchableOpacity
              onPress={submitBid}
              accessibilityRole="button" accessibilityLabel={t("زايد الآن")}
              accessibilityState={{ disabled: busy || !textOf(amount, 20), busy }}
              disabled={busy || !amount}
              style={[styles.bidBtn, (busy || !amount) && { opacity: 0.5 }]}
              testID="auction-bid-submit"
            >
              <Gavel size={18} color={palette.onPrimary} />
              <Text style={styles.bidBtnText}>{busy ? t("جاري الإيداع...") : t("زايد الآن")}</Text>
            </TouchableOpacity>
          </View>
          {buyNow > 0 && topAmount < buyNow && (
            <TouchableOpacity
              onPress={submitBuyNow}
              accessibilityRole="button" accessibilityLabel={t("اشتر الآن")}
              accessibilityState={{ disabled: busy, busy }}
              disabled={busy}
              style={[styles.buyNowBtn, busy && { opacity: 0.5 }]}
              testID="auction-buy-now"
            >
              <Zap size={18} color={palette.onLime} />
              <Text style={styles.bidBtnText}>{t("اشتر الآن")} — {fmt(buyNow)} {t(currency)}</Text>
            </TouchableOpacity>
          )}
          {reportBtn}
        </>
      )}
      {!!textOf(notice, 300) && <Text style={styles.notice} testID="auction-notice" accessibilityLiveRegion="polite">{textOf(notice, 300)}</Text>}
      {!!convoId && (
        <TouchableOpacity testID="auction-open-conversation" accessibilityRole="button"
          onPress={() => callOf(field(safeProps, "onOpenConversation"), convoId)}
          style={styles.buyNowBtn}>
          <Text style={styles.buyNowBtnText}>{t("فتح المحادثة")}</Text>
        </TouchableOpacity>
      )}

      {bidRows.length > 0 && (
        <View style={{ marginTop: 12 }}>
          <Text style={styles.label}>{t("تاريخ المزايدات")}</Text>
          {bidRows.slice(0, 20).map((b, i) => (
            <View key={b.key} style={[styles.bidHistoryRow, i === 0 && styles.bidHistoryTop]}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Text style={styles.bidName}>{b.name || t("مستخدم")}</Text>
                {b.verified && <BadgeCheck size={16} color={field(safeColors, "primary")} />}
                {i === 0 && <Text style={{ color: field(safeColors, "primary"), fontWeight: "800" }}>{t("(الأعلى)")}</Text>}
                {b.kind === "buy_now" && <><Zap size={16} color={field(safeColors, "accent")} /><Text style={{ color: field(safeColors, "accent"), fontWeight: "800" }}>{t("شراء فوري")}</Text></>}
              </View>
              <Text style={styles.bidAmount}>{fmt(b.amount)} {t(currency)}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

function AuctionCountdown(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  const iso = field(plainCopyOf(props), "iso");
  const t = tOf(field(useI18n(), "t"));
  const [remaining, setRemaining] = useState(() => auctionRemainingMs(iso));
  useEffect(() => {
    if (auctionEndMsOf(iso) == null) { setRemaining(null); return undefined; }
    const tick = () => setRemaining(auctionRemainingMs(iso));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [iso]);
  if (remaining == null || !Number.isFinite(remaining)) return null;
  const totalSeconds = Math.floor(remaining / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  return (
    <View style={styles.countRow}>
      <Clock size={16} color={remaining && remaining < 3600e3 ? palette.danger : field(safeColors, "textMuted")} />
      <Text style={[styles.countText, remaining && remaining < 3600e3 && { color: palette.danger }]} testID="auction-countdown">
        {remaining
          ? `${t("متبقي")} ${days} ${t("ي")} ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
          : t("انتهى المزاد")}
      </Text>
    </View>
  );
}

const makeStyles_styles = (palette) => StyleSheet.create({
  panel: {
    backgroundColor: field(safeColors, "surfaceCard"),
    borderRadius: 20,
    borderWidth: 1,
    borderColor: field(safeColors, "accent"),
    padding: 14,
    marginTop: 14,
  },
  headRow: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 10 },
  title: { fontSize: 16, fontWeight: "900", color: field(safeColors, "text") },
  topBox: {
    backgroundColor: field(safeColors, "surfaceElevated"),
    borderRadius: 14,
    padding: 12,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-end",
    marginBottom: 10,
  },
  muted: { fontSize: 12, color: field(safeColors, "textMuted"), fontWeight: "600" },
  current: { fontSize: 26, fontWeight: "900", color: field(safeColors, "accent") },
  currency: { fontSize: 12, fontWeight: "700" },
  countRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  countText: { fontSize: 12, fontWeight: "700", color: field(safeColors, "text") },
  reserveRow: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 10 },
  reserveText: { fontSize: 12, fontWeight: "700" },
  endedBox: {
    backgroundColor: palette.primaryTintBg,
    borderRadius: 14,
    padding: 12,
    alignItems: "center",
  },
  endedText: { fontSize: 14, fontWeight: "700", color: field(safeColors, "text"), textAlign: "center" },
  label: { fontSize: 12, fontWeight: "700", color: field(safeColors, "text"), marginBottom: 6 },
  bidRow: { flexDirection: "row", gap: 8 },
  bidInput: {
    flex: 1,
    backgroundColor: field(safeColors, "surfaceElevated"),
    borderWidth: 1,
    borderColor: field(safeColors, "border"),
    borderRadius: 12,
    paddingHorizontal: 12,
    minHeight: 48,
    fontSize: 16,
    fontWeight: "800",
    color: field(safeColors, "text"),
  },
  bidBtn: {
    backgroundColor: field(safeColors, "primary"),
    borderRadius: 12,
    minHeight: 48,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  buyNowBtn: {
    backgroundColor: field(safeColors, "accent"),
    borderRadius: 12,
    minHeight: 48,
    paddingVertical: 12,
    marginTop: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  bidBtnText: { color: palette.onPrimary, fontSize: 14, fontWeight: "700" },
  secondaryBtn: {
    borderWidth: 1,
    borderColor: field(safeColors, "border"),
    borderRadius: 12,
    minHeight: 48,
    paddingVertical: 10,
    marginTop: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryBtnText: { color: field(safeColors, "text"), fontSize: 14, fontWeight: "700" },
  notice: { fontSize: 12, fontWeight: "700", color: palette.success, marginTop: 8 },
  bidHistoryRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: field(safeColors, "surfaceElevated"),
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 6,
  },
  bidHistoryTop: { borderWidth: 1, borderColor: field(safeColors, "primary") },
  bidName: { fontSize: 12, color: field(safeColors, "text"), fontWeight: "600" },
  bidAmount: { fontSize: 14, fontWeight: "700", color: field(safeColors, "text") },
});
