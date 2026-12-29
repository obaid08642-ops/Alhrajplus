import { useEffect, useState, useCallback, useRef } from "react";
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator, RefreshControl, StyleSheet, Alert } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { Wallet, TrendingUp, TrendingDown, Gift, Sparkles, Coins as CoinsIcon, ShieldCheck, Clock, AlertTriangle, Users, Megaphone } from "lucide-react-native";
import { useAuth } from "../AuthContext";
import api, { formatApiError } from "../api";
import { colors, shadow } from "../theme";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import { ECONOMY_FALLBACK, fill, levelProgress, pendingSummary, purposeLabelKey } from "../coinsEconomy";

// --- watch-0427 hardening helpers (correct-data behaviour preserved) ---
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const recOrNull = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : null);
const arrOf = (v) => (Array.isArray(v) ? v : []);
const textOf = (v, cap = 200) => (typeof v === "string" || typeof v === "number"
  ? String(v).replace(/[\u0000-\u001F\u007F]/g, " ").slice(0, cap) : "");
const finiteOf = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const clampOf = (v, lo, hi) => Math.min(hi, Math.max(lo, finiteOf(v, lo)));
const countOf = (v) => Math.round(clampOf(v, 0, 1000000000));
const moneyTextOf = (v) => clampOf(v, 0, 1000000000000).toLocaleString();
const pctOf = (v) => Math.round(clampOf(v, 0, 100));
const idOf = (v) => { const s = textOf(v, 128).trim(); return s && !/[\s/\\?#]/.test(s) ? s : ""; };
const encId = (v) => encodeURIComponent(idOf(v));
const dateTextOf = (v) => { // invalid date: no display
  if (!v) return ""; const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
};
const rowsOf = (v, key = "id") => { // non-array/null-row/duplicate/missing-id sanitization
  const seen = new Set(); const out = [];
  for (const row of arrOf(v)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const k = idOf(row[key]);
    if (k) { if (seen.has(k)) continue; seen.add(k); }
    out.push(row); if (out.length >= 500) break;
  }
  return out;
};
const tOf = (fn) => (typeof fn === "function"
  ? (s) => { try { const r = fn(s); return typeof r === "string" ? r : textOf(s, 500); } catch { return textOf(s, 500); } }
  : (s) => textOf(s, 500));
const errorTextOf = (e, fallback) => {
  try { const m = formatApiError(e); if (typeof m === "string" && m.trim()) return textOf(m, 300); } catch {}
  return fallback;
};
const safeColors = { background: "#FFFFFF", surface: "#FFFFFF", surfaceElevated: "#F3F4F6",
  border: "#E5E7EB", text: "#111827", textMuted: "#6B7280", primary: "#0F766E",
  primaryFg: "#FFFFFF", accent: "#F59E0B", secondary: "#111827", danger: "#DC2626",
  ...(colors && typeof colors === "object" ? colors : {}) };

const safeShadowCard = recOf(shadow && typeof shadow === "object" ? shadow.card : null);
const fillOf = (template, values) => {
  try { const r = fill(textOf(template, 500), recOf(values)); return typeof r === "string" ? textOf(r, 600) : textOf(template, 500); }
  catch { return textOf(template, 500); }
};
const NAV_ROUTES = ["Login", "MyListings", "Post", "ProfileTab", "StaticPage"];

const emptyCoins = { balance: 0, ledger: [] };

// Points-only wallet: Coins are EARNED ONLY (publish / qualified
// invites / welcome / share-opens) and spent only on featuring a
// listing for 1h/2h/24h. No buy/top-up surface anywhere.
export default function WalletScreen() {
  const i18n = recOf(useI18n());
  const t = tOf(i18n.t);
  const lang = ["ar", "fr", "tr", "en"].includes(textOf(i18n.lang, 8)) ? textOf(i18n.lang, 8) : "en";
  const locale = lang === "ar" ? "ar-SA" : lang === "fr" ? "fr-FR" : lang === "tr" ? "tr-TR" : "en-US";
  const num = (v) => clampOf(v, -1000000000, 1000000000).toLocaleString(locale);
  const date = (v) => { // invalid date: no display
    if (!v) return ""; const d = new Date(v);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(locale, { dateStyle: "medium" });
  };
  const user = recOrNull(recOf(useAuth()).user);
  const palette = { bg: "#FFFFFF", ...recOf(recOf(useThemeMode()).palette) };
  const nav = recOf(useNavigation());
  const aliveRef = useRef(true);
  const seqRef = useRef(0);
  const navRef = useRef(0);
  const claimRef = useRef(false);
  const loadRef = useRef(false);
  useEffect(() => { aliveRef.current = true;
    return () => { aliveRef.current = false; }; }, []);
  const go = (routeName, params) => { // double-tap nav guard + route whitelist
    if (!NAV_ROUTES.includes(routeName)) return;
    const now = Date.now();
    if (now - navRef.current < 800) return;
    navRef.current = now;
    try { if (typeof nav.navigate === "function") nav.navigate(routeName, recOrNull(params) || undefined); } catch {}
  };
  // null = unknown until the API returns it; never render a fake zero.
  const [coins, setCoins] = useState(null);
  const [config, setConfig] = useState(ECONOMY_FALLBACK);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [loadError, setLoadError] = useState("");

  const load = useCallback(async () => {
    if (!user) { setLoading(false); return; }
    if (loadRef.current) return; // double-tap load/refresh guard
    loadRef.current = true;
    const seq = ++seqRef.current;
    setLoadError("");
    try {
      const [coinsRes, ledgerRes, configRes] = await Promise.all([
        api.get("/coins/me"),
        api.get("/coins/ledger", { params: { limit: 200 } }).catch(() => ({ data: null })),
        api.get("/economy/config").catch(() => ({ data: null })),
      ]);
      if (!aliveRef.current || seqRef.current !== seq) return; // alive/sequence race guard
      const coinsData = recOf(recOf(coinsRes).data);
      const ledger = rowsOf(Array.isArray(recOf(ledgerRes).data) ? recOf(ledgerRes).data
        : coinsData.ledger).slice(0, 200);
      setCoins({ ...emptyCoins, ...coinsData, balance: clampOf(coinsData.balance, 0, 1000000000), ledger });
      const configData = recOrNull(recOf(configRes).data);
      if (configData) setConfig({ ...recOf(ECONOMY_FALLBACK), ...configData });
    } catch (e) {
      if (aliveRef.current && seqRef.current === seq)
        setLoadError(errorTextOf(e, t("تعذر تحميل سجل Coins")));
    } finally {
      loadRef.current = false;
      if (aliveRef.current && seqRef.current === seq) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [user, t]);

  useEffect(() => { load(); }, [load]);

  const hasWelcomeCoins = !!(coins && coins.welcome_claimed === true) || rowsOf(coins && coins.ledger).some((tx) => tx.type === "welcome_bonus" || tx.purpose === "welcome_bonus" || tx.idempotency_key === "welcome_coins_v1");
  const claimWelcomeCoins = async () => { // earned-only welcome claim; no purchase/top-up added
    if (claimRef.current) return; // double-tap claim guard
    claimRef.current = true;
    setClaiming(true);
    try {
      const data = recOf(recOf(await api.post("/coins/claim-welcome-bonus")).data);
      if (!aliveRef.current) return;
      Alert.alert(t("تم"), `${t("تم استلام مكافأة الـCoins")} +${num(clampOf(data.amount, 0, 1000000))} Coins`);
      setCoins((old) => ({ ...recOf(old || emptyCoins), balance: clampOf(data.balance, 0, 1000000000) }));
      load();
    } catch (e) {
      if (aliveRef.current) Alert.alert(t("تنبيه"), errorTextOf(e, t("تعذر استلام مكافأة الـCoins")));
    } finally {
      claimRef.current = false;
      if (aliveRef.current) setClaiming(false);
    }
  };

  if (!user) {
    return <View testID="wallet-guest" style={[styles.centerWrap, { backgroundColor: palette.bg }]}>
      <Wallet size={48} color={safeColors.textMuted} />
      <Text style={styles.guestText}>{t("سجّل دخولك لعرض محفظتك")}</Text>
      <TouchableOpacity accessibilityRole="button" testID="wallet-guest-login-btn" onPress={() => go("Login", { returnTo: "Wallet" })} style={styles.signInBtn}><Text style={styles.signInText}>{t("تسجيل الدخول")}</Text></TouchableOpacity>
    </View>;
  }

  const safeConfig = recOf(config);
  const progressRaw = (() => { try {
    return recOf(levelProgress(coins && recOrNull(coins.level_state)
      ? { ...recOf(coins.level_state), level: coins.level } : null));
  } catch { return {}; } })();
  const progress = { ...progressRaw,
    level: Math.round(clampOf(progressRaw.level, 1, 4)),
    nextLevel: progressRaw.nextLevel === null ? null : Math.round(clampOf(progressRaw.nextLevel, 1, 4)),
    percent: pctOf(progressRaw.percent),
    needApproved: countOf(progressRaw.needApproved),
    needInvites: countOf(progressRaw.needInvites),
    approved: countOf(progressRaw.approved),
    invites: countOf(progressRaw.invites) };
  const pendingRaw = (() => { try { return recOf(pendingSummary(coins)); } catch { return {}; } })();
  const pending = { total: clampOf(pendingRaw.total, 0, 1000000000),
    earliestRelease: date(pendingRaw.earliestRelease) ? pendingRaw.earliestRelease : "" };
  const monthlyCap = clampOf(coins && coins.monthly_earn_cap !== undefined && coins.monthly_earn_cap !== null
    ? coins.monthly_earn_cap : safeConfig.monthly_earn_cap, 0, 1000000000);
  const monthlyEarned = clampOf(coins && coins.monthly_earned, 0, 1000000000);
  const monthlyPct = monthlyCap > 0 ? pctOf(100 * monthlyEarned / monthlyCap) : 0;
  const concurrentCurrent = countOf(coins && coins.concurrent_featured_current);
  const concurrentLimit = Math.max(1, countOf(coins && coins.concurrent_featured_limit) || 1);
  const spendLocked = !!(coins && recOf(coins.spend_gate).allowed === false);
  const expiringSoon = clampOf(coins && coins.expiring_soon_amount, 0, 1000000000);
  const expiryDays = Math.round(clampOf(coins && coins.expiry_days !== undefined && coins.expiry_days !== null
    ? coins.expiry_days : safeConfig.coins_expiry_days, 1, 3650));
  const discountPct = pctOf(coins && coins.level_discount_pct);
  const nextLevelText = progress.nextLevel === null ? t("وصلت إلى أعلى مستوى")
    : progress.level === 1 ? fillOf(t("للوصول إلى المستوى {level}: {n} إعلان معتمد إضافي أو {m} دعوة مؤهلة إضافية"), { level: progress.nextLevel, n: progress.needApproved, m: progress.needInvites })
    : progress.level === 2 ? fillOf(t("للوصول إلى المستوى 3: {n} إعلان معتمد إضافي مع تقييم جيد وبدون بلاغات مفتوحة — أو {m} دعوة مؤهلة للوصول إلى المستوى 4"), { n: progress.needApproved, m: progress.needInvites })
    : fillOf(t("للوصول إلى المستوى {level}: {m} دعوة مؤهلة إضافية"), { level: progress.nextLevel, m: progress.needInvites });

  return <ScrollView style={{ flex: 1, backgroundColor: palette.bg }} contentContainerStyle={{ padding: 12, paddingTop: 12, paddingBottom: 130 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} tintColor={safeColors.primary} />}>
    <View style={[styles.coinsCard, safeShadowCard]} testID="coins-wallet-card">
      <View style={styles.coinsRow}><CoinsIcon size={19} color="#B7791F" /><Text style={styles.coinsLabel}>{t("رصيد Coins")}</Text>
        {coins && <Text style={styles.levelBadge} testID="coins-level-badge">{fillOf(t("المستوى {level} من 4"), { level: progress.level })}</Text>}
      </View>
      <Text style={styles.coinsBalance} testID="coins-balance">{coins ? num(coins.balance) : "—"}</Text>
      <Text style={styles.coinsSub}>{t("Coins مكافآت افتراضية داخل المنصة وليست نقوداً، وتُستخدم لتمييز الإعلانات فقط.")}</Text>
      <Text style={[styles.coinsSub, { fontWeight: "800", color: safeColors.text }]}>{t("Coins تُكسب فقط ولا تُشترى — النشر والتجديد مجانيان دائماً.")}</Text>
      <Text style={styles.coinsSub}>{fillOf(t("صلاحية Coins: {days} يوماً من تاريخ كسبها، وننبّهك قبل انتهائها."), { days: expiryDays })}</Text>
    </View>

    {loadError ? <View style={styles.errorCard} testID="coins-load-error" accessibilityLiveRegion="polite"><Text style={styles.errorText}>{loadError}</Text><TouchableOpacity accessibilityRole="button" onPress={load} testID="coins-retry"><Text style={styles.retryText}>{t("إعادة المحاولة")}</Text></TouchableOpacity></View> : null}

    {coins && expiringSoon > 0 && <View style={styles.expiryCard} testID="coins-expiring-soon">
      <AlertTriangle size={18} color="#B45309" />
      <Text style={[styles.verifyText, { color: safeColors.text }]}>{fillOf(t("{amount} Coins تنتهي صلاحيتها في {date} — استخدمها في تمييز إعلان قبل انتهائها."), { amount: num(expiringSoon), date: date(coins.expiring_soon_earliest_at) })}</Text>
      <TouchableOpacity accessibilityRole="button" onPress={() => go("MyListings")} style={styles.expiryBtn}><Text style={styles.expiryBtnText}>{t("عزّز إعلاناً")}</Text></TouchableOpacity>
    </View>}

    {coins && spendLocked && <View style={styles.verifyCard} testID="coins-spend-locked"><ShieldCheck size={18} color={safeColors.primary} /><Text style={styles.verifyText}>{t("صرف Coins مقفل حتى توثّق حسابك وتنشر إعلاناً معتمداً.")}</Text></View>}

    {coins && <View style={styles.sectionCard} testID="coins-level-card">
      <View style={styles.sectionHead}><Text style={styles.sectionTitle}>{t("مستواك الحالي")}</Text><Text style={styles.levelText}>{fillOf(t("المستوى {level} من 4"), { level: progress.level })}</Text></View>
      <View style={styles.progressTrack} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: progress.percent }}><View style={[styles.progressFill, { width: `${progress.percent}%` }]} /></View>
      <Text style={styles.sectionSub}>{nextLevelText}</Text>
      <Text style={styles.sectionSub}>{fillOf(t("إعلانات معتمدة: {n}"), { n: num(progress.approved) })} · {fillOf(t("دعوات مؤهلة: {n}"), { n: num(progress.invites) })}{discountPct > 0 ? ` · ${fillOf(t("خصم التمييز لمستواك: {pct}٪"), { pct: discountPct })}` : ""}</Text>
      <Text style={styles.sectionSub} testID="coins-concurrent">{fillOf(t("إعلانات مميزة الآن: {current} من {limit} (حد مستواك)"), { current: num(concurrentCurrent), limit: num(concurrentLimit) })}</Text>
      {concurrentCurrent >= concurrentLimit && <Text style={[styles.sectionSub, { color: "#B45309", fontWeight: "700" }]} testID="coins-concurrent-full">{t("وصلت إلى حد الإعلانات المميزة المتزامنة لمستواك؛ انتظر انتهاء تمييز قائم أو ارفع مستواك.")}</Text>}
    </View>}

    {coins && <View style={styles.sectionCard} testID="coins-pending-card">
      <View style={styles.sectionHead}><View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Clock size={16} color={safeColors.primary} /><Text style={styles.sectionTitle}>{t("Coins قيد الانتظار")}</Text></View>{pending.total > 0 && <Text style={styles.pendingAmount}>{num(pending.total)}</Text>}</View>
      {pending.total > 0 ? <>
        <Text style={styles.sectionSub}>{t("مكافآت قيد الانتظار لم تُضف إلى رصيدك بعد؛ تُضاف بعد انتهاء فترة الانتظار ما لم تُسترجع — كحذف الإعلان أو رفضه خلال فترة الاسترجاع — أو يؤجلها حد الكسب الشهري.")}</Text>
        {pending.earliestRelease && <Text style={styles.sectionSub}>{fillOf(t("أقرب موعد إضافة: {date}"), { date: date(pending.earliestRelease) })}</Text>}
      </> : <Text style={styles.sectionSub}>{t("لا توجد Coins قيد الانتظار حالياً")}</Text>}
    </View>}

    {coins && <View style={styles.sectionCard} testID="coins-monthly-cap-card">
      <Text style={styles.sectionTitle}>{t("حد الكسب الشهري")}</Text>
      <View style={[styles.progressTrack, { marginTop: 8 }]} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: monthlyPct }}><View style={[styles.progressFill, { width: `${monthlyPct}%`, backgroundColor: safeColors.primary }]} /></View>
      <Text style={[styles.sectionSub, { marginTop: 6 }]}>{fillOf(t("كسبت هذا الشهر {earned} من {cap} Coins — المتبقي {remaining}"), { earned: num(monthlyEarned), cap: num(monthlyCap), remaining: num(clampOf(coins.monthly_earn_remaining !== undefined && coins.monthly_earn_remaining !== null ? coins.monthly_earn_remaining : Math.max(0, monthlyCap - monthlyEarned), 0, 1000000000)) })}</Text>
    </View>}

    <View style={styles.sectionCard} testID="coins-how-to-earn">
      <Text style={[styles.sectionTitle, { marginBottom: 8 }]}>{t("كيف تكسب Coins؟")}</Text>
      <EarnRow icon={Megaphone} text={fillOf(t("انشر إعلاناً: {n} Coins عن كل إعلان معتمد (حتى {cap} في اليوم)، تُضاف بعد {hours} ساعة."), { n: num(safeConfig.publish_coins), cap: num(safeConfig.publish_daily_cap), hours: num(safeConfig.publish_hold_hours) })} />
      <EarnRow icon={Users} text={fillOf(t("ادعُ أصدقاءك: {n} Coins لك و{m} Coins لصديقك عند تأهّل الدعوة (حتى {cap} في الشهر)."), { n: num(safeConfig.referral_coins), m: num(safeConfig.referral_invitee_coins), cap: num(safeConfig.referral_monthly_cap) })} />
      <EarnRow icon={Gift} text={fillOf(t("مكافأة ترحيب {n} Coins عند توثيق حسابك."), { n: num(safeConfig.welcome_coins) })} />
      <EarnRow icon={Sparkles} text={fillOf(t("فتح روابط مشاركة إعلاناتك: {n} Coins حتى {cap} في اليوم."), { n: num(safeConfig.share_open_coins), cap: num(safeConfig.share_daily_cap) })} />
      <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
        <TouchableOpacity accessibilityRole="button" onPress={() => go("Post")} style={styles.ctaPrimary} testID="wallet-post-cta"><Text style={styles.ctaPrimaryText}>{t("انشر إعلانك مجاناً")}</Text></TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" onPress={() => go("ProfileTab")} style={styles.ctaGhost} testID="wallet-invite-cta"><Text style={styles.ctaGhostText}>{t("ادعُ أصدقاءك واكسب")}</Text></TouchableOpacity>
      </View>
    </View>

    {user.verified && coins && !hasWelcomeCoins && <View style={styles.bonusCard} testID="welcome-coins-card">
      <View style={styles.bonusIcon}><Gift size={22} color={safeColors.accent} /></View>
      <View style={{ flex: 1 }}><Text style={styles.bonusTitle}>{t("مكافأة الترحيب بالـCoins")}</Text><Text style={styles.bonusSub}>{t("مكافأة افتراضية اختيارية بعد توثيق الحساب؛ لا تضيف أي رصيد نقدي.")}</Text></View>
      <TouchableOpacity accessibilityRole="button" onPress={claimWelcomeCoins} disabled={claiming} accessibilityState={{ disabled: claiming, busy: claiming }} accessibilityLabel={t("استلم Coins")} style={styles.bonusBtn}>{claiming ? <ActivityIndicator color={safeColors.secondary} size="small" /> : <Sparkles size={14} color={safeColors.secondary} />}<Text style={styles.bonusBtnText}>{t("استلم Coins")}</Text></TouchableOpacity>
    </View>}
    {!user.verified && <View style={styles.verifyCard}><ShieldCheck size={18} color={safeColors.primary} /><Text style={styles.verifyText}>{t("وثّق حسابك أولاً لإتاحة مكافأة الترحيب بالـCoins إن كانت مفعلة.")}</Text></View>}

    <View style={styles.quickRow}>
      <TouchableOpacity accessibilityRole="button" onPress={() => go("MyListings")} style={[styles.quickCard, { flex: 1 }]}><Sparkles size={22} color={safeColors.primary} /><Text style={styles.quickTitle}>{t("عزّز إعلاناً")}</Text><Text style={styles.quickSub}>{t("يُخصم من رصيد Coins فقط")}</Text></TouchableOpacity>
      <TouchableOpacity accessibilityRole="button" onPress={() => go("StaticPage", { key: "refunds" })} style={[styles.quickCard, { flex: 1 }]}><ShieldCheck size={22} color="#B7791F" /><Text style={styles.quickTitle}>{t("سياسة الاسترداد ونقاط Coins")}</Text><Text style={styles.quickSub}>{fillOf(t("صلاحية Coins: {days} يوماً من تاريخ كسبها، وننبّهك قبل انتهائها."), { days: expiryDays })}</Text></TouchableOpacity>
    </View>

    <LedgerSection title={t("سجل Coins")} sub={t("الحركات المُضافة إلى رصيدك والمخصومة منه")} rows={coins?.ledger || []} loading={loading} locale={locale} emptyText={coins ? t("لا توجد حركات Coins بعد") : t("تعذر تحميل سجل Coins")} t={t} />
  </ScrollView>;
}

function EarnRow(props) {
  const safeProps = recOf(props);
  const Icon = typeof safeProps.icon === "function" ? safeProps.icon : Sparkles;
  return <View style={{ flexDirection: "row", gap: 8, marginBottom: 8 }}><Icon size={16} color={safeColors.primary} style={{ marginTop: 2 }} /><Text style={{ flex: 1, fontSize: 12, lineHeight: 18, color: safeColors.text }}>{textOf(safeProps.text, 400)}</Text></View>;
}

function LedgerSection(props) {
  const safeProps = recOf(props);
  const rows = rowsOf(safeProps.rows).slice(0, 200);
  const locale = ["ar-SA", "fr-FR", "tr-TR", "en-US"].includes(safeProps.locale) ? safeProps.locale : "en-US";
  const t = tOf(safeProps.t);
  return <View style={[styles.txWrap, { marginTop: 14 }]}><View style={styles.txHead}><Text style={styles.txHeadText}>{textOf(safeProps.title, 120)}</Text><Text style={styles.txHeadSub}>{textOf(safeProps.sub, 200)}</Text></View>{safeProps.loading ? <ActivityIndicator color={safeColors.primary} style={{ padding: 24 }} /> : rows.length === 0 ? <Text style={styles.emptyText} accessibilityLiveRegion="polite">{textOf(safeProps.emptyText, 200)}</Text> : rows.map((tx, i) => <LedgerRow key={idOf(tx.id) || `row-${i}`} tx={tx} locale={locale} last={i === rows.length - 1} t={t} />)}</View>;
}

function LedgerRow(props) {
  const safeProps = recOf(props);
  const tx = recOf(safeProps.tx);
  const locale = ["ar-SA", "fr-FR", "tr-TR", "en-US"].includes(safeProps.locale) ? safeProps.locale : "en-US";
  const t = tOf(safeProps.t);
  const amount = clampOf(tx.amount, -1000000000, 1000000000);
  const positive = amount > 0;
  const labelKey = (() => { try { return textOf(purposeLabelKey(tx), 200); } catch { return ""; } })();
  const description = labelKey ? t(labelKey)
    : textOf(tx.description || tx.purpose || tx.type, 160) || "—";
  const when = (() => { // invalid date: no display
    if (!tx.created_at) return ""; const d = new Date(tx.created_at);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
  })();
  return <View style={[styles.txRow, safeProps.last && { borderBottomWidth: 0 }]} testID={idOf(tx.id) ? `tx-${idOf(tx.id)}` : "tx-row"}><View style={[styles.txIcon, { backgroundColor: positive ? "#D1FAE5" : "#FEE2E2" }]}>{positive ? <TrendingUp size={16} color="#10B981" /> : <TrendingDown size={16} color="#EF4444" />}</View><View style={{ flex: 1, minWidth: 0 }}><Text style={styles.txDesc} numberOfLines={1}>{description}</Text><Text style={styles.txDate}>{when}{positive ? ` · ${t("مُضافة إلى الرصيد")}` : ""}</Text></View><Text style={[styles.txAmount, { color: positive ? "#10B981" : "#EF4444" }]}>{positive ? "+" : ""}{amount.toLocaleString(locale)}</Text></View>;
}

const styles = StyleSheet.create({
  centerWrap: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 },
  guestText: { color: safeColors.textMuted, fontSize: 14 }, signInBtn: { backgroundColor: safeColors.primary, borderRadius: 999, paddingHorizontal: 22, paddingVertical: 10 }, signInText: { color: "#fff", fontSize: 13, fontWeight: "800" },
  coinsCard: { backgroundColor: "#FFF8DD", borderWidth: 1, borderColor: "#F7D98A", borderRadius: 24, padding: 18 }, coinsRow: { flexDirection: "row", alignItems: "center", gap: 6 }, coinsLabel: { color: safeColors.text, fontSize: 13, fontWeight: "800" }, coinsBalance: { color: "#9A6A00", fontSize: 36, fontWeight: "900", marginTop: 6 }, coinsSub: { color: safeColors.textMuted, fontSize: 11, lineHeight: 17, marginTop: 4 },
  levelBadge: { marginStart: "auto", backgroundColor: "rgba(245,158,11,0.15)", color: "#B45309", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3, fontSize: 11, fontWeight: "800", overflow: "hidden" },
  sectionCard: { marginTop: 12, backgroundColor: safeColors.surface, borderRadius: 18, borderWidth: 1, borderColor: safeColors.border, padding: 14 },
  sectionHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  sectionTitle: { fontSize: 13, fontWeight: "900", color: safeColors.text },
  sectionSub: { fontSize: 11, lineHeight: 17, color: safeColors.textMuted, marginTop: 4 },
  levelText: { fontSize: 12, fontWeight: "800", color: "#B45309" },
  progressTrack: { height: 10, borderRadius: 999, backgroundColor: safeColors.border, overflow: "hidden" },
  progressFill: { height: "100%", borderRadius: 999, backgroundColor: "#F59E0B" },
  pendingAmount: { fontSize: 20, fontWeight: "900", color: safeColors.text },
  expiryCard: { marginTop: 12, backgroundColor: "rgba(245,158,11,0.10)", borderWidth: 1, borderColor: "rgba(245,158,11,0.45)", borderRadius: 16, padding: 13, flexDirection: "row", gap: 9, alignItems: "center" },
  expiryBtn: { backgroundColor: "#F59E0B", borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7 }, expiryBtnText: { color: "#fff", fontWeight: "800", fontSize: 11 },
  ctaPrimary: { backgroundColor: safeColors.primary, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 }, ctaPrimaryText: { color: "#fff", fontWeight: "800", fontSize: 12 },
  ctaGhost: { borderWidth: 1, borderColor: safeColors.border, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 }, ctaGhostText: { color: safeColors.text, fontWeight: "800", fontSize: 12 },
  bonusCard: { marginTop: 12, backgroundColor: safeColors.surface, borderRadius: 18, borderWidth: 2, borderStyle: "dashed", borderColor: safeColors.accent, padding: 14, flexDirection: "row", alignItems: "center", gap: 12 }, bonusIcon: { width: 44, height: 44, borderRadius: 999, backgroundColor: "rgba(255,209,102,0.18)", alignItems: "center", justifyContent: "center" }, bonusTitle: { fontSize: 13, fontWeight: "800", color: safeColors.text }, bonusSub: { fontSize: 11, color: safeColors.textMuted, marginTop: 1 }, bonusBtn: { backgroundColor: safeColors.accent, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8, flexDirection: "row", alignItems: "center", gap: 5 }, bonusBtnText: { color: safeColors.secondary, fontWeight: "800", fontSize: 12 },
  verifyCard: { marginTop: 12, backgroundColor: safeColors.surface, borderRadius: 16, borderWidth: 1, borderColor: safeColors.border, padding: 13, flexDirection: "row", gap: 9, alignItems: "center" }, verifyText: { flex: 1, color: safeColors.textMuted, fontSize: 11, lineHeight: 17 },
  quickRow: { flexDirection: "row", gap: 10, marginTop: 12 }, quickCard: { backgroundColor: safeColors.surface, borderRadius: 18, borderWidth: 1, borderColor: safeColors.border, padding: 14, gap: 4 }, quickTitle: { fontSize: 13, fontWeight: "800", color: safeColors.text, marginTop: 4 }, quickSub: { fontSize: 10, color: safeColors.textMuted, lineHeight: 15 },
  errorCard: { marginTop: 12, backgroundColor: "#FEF2F2", borderWidth: 1, borderColor: "#FECACA", borderRadius: 16, padding: 14, flexDirection: "row", alignItems: "center", gap: 12 }, errorText: { flex: 1, color: "#B91C1C", fontSize: 12, lineHeight: 18 }, retryText: { color: "#B91C1C", fontWeight: "900", fontSize: 12 },
  txWrap: { backgroundColor: safeColors.surface, borderRadius: 18, borderWidth: 1, borderColor: safeColors.border, overflow: "hidden" }, txHead: { paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: 1, borderColor: safeColors.border }, txHeadText: { fontSize: 13, fontWeight: "800", color: safeColors.text }, txHeadSub: { fontSize: 10, color: safeColors.textMuted, marginTop: 1 }, emptyText: { padding: 24, textAlign: "center", color: safeColors.textMuted, fontSize: 12 }, txRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: 1, borderColor: safeColors.border }, txIcon: { width: 36, height: 36, borderRadius: 999, alignItems: "center", justifyContent: "center" }, txDesc: { fontSize: 13, fontWeight: "700", color: safeColors.text }, txDate: { fontSize: 10, color: safeColors.textMuted, marginTop: 1 }, txAmount: { fontSize: 15, fontWeight: "900" },
});
