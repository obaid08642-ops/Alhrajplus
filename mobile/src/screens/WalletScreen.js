import { useEffect, useState, useCallback } from "react";
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator, RefreshControl, StyleSheet, Alert } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { Wallet, TrendingUp, TrendingDown, Gift, Sparkles, Coins as CoinsIcon, ShieldCheck, Clock, AlertTriangle, Users, Megaphone } from "lucide-react-native";
import { useAuth } from "../AuthContext";
import api, { formatApiError } from "../api";
import { colors, shadow } from "../theme";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ECONOMY_FALLBACK, fill, levelProgress, pendingSummary, purposeLabelKey } from "../coinsEconomy";

const emptyCoins = { balance: 0, ledger: [] };

// Points-only wallet: Coins are EARNED ONLY (publish / qualified
// invites / welcome / share-opens) and spent only on featuring a
// listing for 1h/2h/24h. No buy/top-up surface anywhere.
export default function WalletScreen() {
  const { t, lang } = useI18n();
  const locale = lang === "ar" ? "ar-SA" : lang === "fr" ? "fr-FR" : lang === "tr" ? "tr-TR" : "en-US";
  const num = (v) => Number(v || 0).toLocaleString(locale);
  const date = (v) => v ? new Date(v).toLocaleDateString(locale, { dateStyle: "medium" }) : "";
  const { user } = useAuth();
  const { palette } = useThemeMode();
  const nav = useNavigation();
  const insets = useSafeAreaInsets();
  // null = unknown until the API returns it; never render a fake zero.
  const [coins, setCoins] = useState(null);
  const [config, setConfig] = useState(ECONOMY_FALLBACK);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [loadError, setLoadError] = useState("");

  const load = useCallback(async () => {
    if (!user) { setLoading(false); return; }
    setLoadError("");
    try {
      const [coinsRes, ledgerRes, configRes] = await Promise.all([
        api.get("/coins/me"),
        api.get("/coins/ledger", { params: { limit: 200 } }).catch(() => ({ data: null })),
        api.get("/economy/config").catch(() => ({ data: null })),
      ]);
      const ledger = Array.isArray(ledgerRes.data) ? ledgerRes.data
        : Array.isArray(coinsRes.data?.ledger) ? coinsRes.data.ledger : [];
      setCoins({ ...emptyCoins, ...(coinsRes.data || {}), ledger });
      if (configRes.data && typeof configRes.data === "object") setConfig({ ...ECONOMY_FALLBACK, ...configRes.data });
    } catch (e) {
      setLoadError(formatApiError(e) || t("تعذر تحميل سجل Coins"));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user, t]);

  useEffect(() => { load(); }, [load]);

  const hasWelcomeCoins = coins?.welcome_claimed === true || (coins?.ledger || []).some((tx) => tx.type === "welcome_bonus" || tx.purpose === "welcome_bonus" || tx.idempotency_key === "welcome_coins_v1");
  const claimWelcomeCoins = async () => {
    setClaiming(true);
    try {
      const { data } = await api.post("/coins/claim-welcome-bonus");
      Alert.alert(t("تم"), `${t("تم استلام مكافأة الـCoins")} +${num(data.amount)} Coins`);
      setCoins((old) => ({ ...(old || emptyCoins), balance: data.balance }));
      load();
    } catch (e) {
      Alert.alert(t("تنبيه"), formatApiError(e) || t("تعذر استلام مكافأة الـCoins"));
    } finally {
      setClaiming(false);
    }
  };

  if (!user) {
    return <View style={[styles.centerWrap, { backgroundColor: palette.bg }]}>
      <Wallet size={48} color={colors.textMuted} />
      <Text style={styles.guestText}>{t("سجّل دخولك لعرض محفظتك")}</Text>
      <TouchableOpacity onPress={() => nav.navigate("Login")} style={styles.signInBtn}><Text style={styles.signInText}>{t("تسجيل الدخول")}</Text></TouchableOpacity>
    </View>;
  }

  const progress = levelProgress(coins?.level_state ? { ...coins.level_state, level: coins.level } : null);
  const pending = pendingSummary(coins);
  const monthlyCap = Number(coins?.monthly_earn_cap ?? config.monthly_earn_cap);
  const monthlyEarned = Number(coins?.monthly_earned || 0);
  const monthlyPct = monthlyCap > 0 ? Math.min(100, Math.round(100 * monthlyEarned / monthlyCap)) : 0;
  const concurrentCurrent = Number(coins?.concurrent_featured_current || 0);
  const concurrentLimit = Number(coins?.concurrent_featured_limit || 1);
  const spendLocked = coins?.spend_gate && coins.spend_gate.allowed === false;
  const expiringSoon = Number(coins?.expiring_soon_amount || 0);
  const nextLevelText = progress.nextLevel === null ? t("وصلت إلى أعلى مستوى")
    : progress.level === 1 ? fill(t("للوصول إلى المستوى {level}: {n} إعلان معتمد إضافي أو {m} دعوة مؤهلة إضافية"), { level: progress.nextLevel, n: progress.needApproved, m: progress.needInvites })
    : progress.level === 2 ? fill(t("للوصول إلى المستوى 3: {n} إعلان معتمد إضافي مع تقييم جيد وبدون بلاغات مفتوحة — أو {m} دعوة مؤهلة للوصول إلى المستوى 4"), { n: progress.needApproved, m: progress.needInvites })
    : fill(t("للوصول إلى المستوى {level}: {m} دعوة مؤهلة إضافية"), { level: progress.nextLevel, m: progress.needInvites });

  return <ScrollView style={{ flex: 1, backgroundColor: palette.bg }} contentContainerStyle={{ padding: 12, paddingTop: insets.top + 12, paddingBottom: 130 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} tintColor={colors.primary} />}>
    <View style={[styles.coinsCard, shadow.card]} testID="coins-wallet-card">
      <View style={styles.coinsRow}><CoinsIcon size={19} color="#B7791F" /><Text style={styles.coinsLabel}>{t("رصيد Coins")}</Text>
        {coins && <Text style={styles.levelBadge} testID="coins-level-badge">{fill(t("المستوى {level} من 4"), { level: progress.level })}</Text>}
      </View>
      <Text style={styles.coinsBalance} testID="coins-balance">{coins ? num(coins.balance) : "—"}</Text>
      <Text style={styles.coinsSub}>{t("Coins مكافآت افتراضية داخل المنصة وليست نقوداً، وتُستخدم لتمييز الإعلانات فقط.")}</Text>
      <Text style={[styles.coinsSub, { fontWeight: "800", color: colors.text }]}>{t("Coins تُكسب فقط ولا تُشترى — النشر والتجديد مجانيان دائماً.")}</Text>
      <Text style={styles.coinsSub}>{fill(t("صلاحية Coins: {days} يوماً من تاريخ كسبها، وننبّهك قبل انتهائها."), { days: coins?.expiry_days ?? config.coins_expiry_days })}</Text>
    </View>

    {loadError ? <View style={styles.errorCard} testID="coins-load-error"><Text style={styles.errorText}>{loadError}</Text><TouchableOpacity onPress={load} testID="coins-retry"><Text style={styles.retryText}>{t("إعادة المحاولة")}</Text></TouchableOpacity></View> : null}

    {coins && expiringSoon > 0 && <View style={styles.expiryCard} testID="coins-expiring-soon">
      <AlertTriangle size={18} color="#B45309" />
      <Text style={[styles.verifyText, { color: colors.text }]}>{fill(t("{amount} Coins تنتهي صلاحيتها في {date} — استخدمها في تمييز إعلان قبل انتهائها."), { amount: num(expiringSoon), date: date(coins.expiring_soon_earliest_at) })}</Text>
      <TouchableOpacity onPress={() => nav.navigate("MyListings")} style={styles.expiryBtn}><Text style={styles.expiryBtnText}>{t("عزّز إعلاناً")}</Text></TouchableOpacity>
    </View>}

    {coins && spendLocked && <View style={styles.verifyCard} testID="coins-spend-locked"><ShieldCheck size={18} color={colors.primary} /><Text style={styles.verifyText}>{t("صرف Coins مقفل حتى توثّق حسابك وتنشر إعلاناً معتمداً.")}</Text></View>}

    {coins && <View style={styles.sectionCard} testID="coins-level-card">
      <View style={styles.sectionHead}><Text style={styles.sectionTitle}>{t("مستواك الحالي")}</Text><Text style={styles.levelText}>{fill(t("المستوى {level} من 4"), { level: progress.level })}</Text></View>
      <View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${progress.percent}%` }]} /></View>
      <Text style={styles.sectionSub}>{nextLevelText}</Text>
      <Text style={styles.sectionSub}>{fill(t("إعلانات معتمدة: {n}"), { n: num(progress.approved) })} · {fill(t("دعوات مؤهلة: {n}"), { n: num(progress.invites) })}{Number(coins.level_discount_pct) > 0 ? ` · ${fill(t("خصم التمييز لمستواك: {pct}٪"), { pct: coins.level_discount_pct })}` : ""}</Text>
      <Text style={styles.sectionSub} testID="coins-concurrent">{fill(t("إعلانات مميزة الآن: {current} من {limit} (حد مستواك)"), { current: num(concurrentCurrent), limit: num(concurrentLimit) })}</Text>
      {concurrentCurrent >= concurrentLimit && <Text style={[styles.sectionSub, { color: "#B45309", fontWeight: "700" }]} testID="coins-concurrent-full">{t("وصلت إلى حد الإعلانات المميزة المتزامنة لمستواك؛ انتظر انتهاء تمييز قائم أو ارفع مستواك.")}</Text>}
    </View>}

    {coins && <View style={styles.sectionCard} testID="coins-pending-card">
      <View style={styles.sectionHead}><View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Clock size={16} color={colors.primary} /><Text style={styles.sectionTitle}>{t("Coins قيد الانتظار")}</Text></View>{pending.total > 0 && <Text style={styles.pendingAmount}>{num(pending.total)}</Text>}</View>
      {pending.total > 0 ? <>
        <Text style={styles.sectionSub}>{t("مكافآت قيد الانتظار لم تُضف إلى رصيدك بعد؛ تُضاف بعد انتهاء فترة الانتظار ما لم تُسترجع — كحذف الإعلان أو رفضه خلال فترة الاسترجاع — أو يؤجلها حد الكسب الشهري.")}</Text>
        {pending.earliestRelease && <Text style={styles.sectionSub}>{fill(t("أقرب موعد إضافة: {date}"), { date: date(pending.earliestRelease) })}</Text>}
      </> : <Text style={styles.sectionSub}>{t("لا توجد Coins قيد الانتظار حالياً")}</Text>}
    </View>}

    {coins && <View style={styles.sectionCard} testID="coins-monthly-cap-card">
      <Text style={styles.sectionTitle}>{t("حد الكسب الشهري")}</Text>
      <View style={[styles.progressTrack, { marginTop: 8 }]}><View style={[styles.progressFill, { width: `${monthlyPct}%`, backgroundColor: colors.primary }]} /></View>
      <Text style={[styles.sectionSub, { marginTop: 6 }]}>{fill(t("كسبت هذا الشهر {earned} من {cap} Coins — المتبقي {remaining}"), { earned: num(monthlyEarned), cap: num(monthlyCap), remaining: num(coins.monthly_earn_remaining ?? Math.max(0, monthlyCap - monthlyEarned)) })}</Text>
    </View>}

    <View style={styles.sectionCard} testID="coins-how-to-earn">
      <Text style={[styles.sectionTitle, { marginBottom: 8 }]}>{t("كيف تكسب Coins؟")}</Text>
      <EarnRow icon={Megaphone} text={fill(t("انشر إعلاناً: {n} Coins عن كل إعلان معتمد (حتى {cap} في اليوم)، تُضاف بعد {hours} ساعة."), { n: num(config.publish_coins), cap: num(config.publish_daily_cap), hours: num(config.publish_hold_hours) })} />
      <EarnRow icon={Users} text={fill(t("ادعُ أصدقاءك: {n} Coins لك و{m} Coins لصديقك عند تأهّل الدعوة (حتى {cap} في الشهر)."), { n: num(config.referral_coins), m: num(config.referral_invitee_coins), cap: num(config.referral_monthly_cap) })} />
      <EarnRow icon={Gift} text={fill(t("مكافأة ترحيب {n} Coins عند توثيق حسابك."), { n: num(config.welcome_coins) })} />
      <EarnRow icon={Sparkles} text={fill(t("فتح روابط مشاركة إعلاناتك: {n} Coins حتى {cap} في اليوم."), { n: num(config.share_open_coins), cap: num(config.share_daily_cap) })} />
      <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
        <TouchableOpacity onPress={() => nav.navigate("Post")} style={styles.ctaPrimary} testID="wallet-post-cta"><Text style={styles.ctaPrimaryText}>{t("انشر إعلانك مجاناً")}</Text></TouchableOpacity>
        <TouchableOpacity onPress={() => nav.navigate("ProfileTab")} style={styles.ctaGhost} testID="wallet-invite-cta"><Text style={styles.ctaGhostText}>{t("ادعُ أصدقاءك واكسب")}</Text></TouchableOpacity>
      </View>
    </View>

    {user.verified && coins && !hasWelcomeCoins && <View style={styles.bonusCard} testID="welcome-coins-card">
      <View style={styles.bonusIcon}><Gift size={22} color={colors.accent} /></View>
      <View style={{ flex: 1 }}><Text style={styles.bonusTitle}>{t("مكافأة الترحيب بالـCoins")}</Text><Text style={styles.bonusSub}>{t("مكافأة افتراضية اختيارية بعد توثيق الحساب؛ لا تضيف أي رصيد نقدي.")}</Text></View>
      <TouchableOpacity onPress={claimWelcomeCoins} disabled={claiming} style={styles.bonusBtn}>{claiming ? <ActivityIndicator color={colors.secondary} size="small" /> : <Sparkles size={14} color={colors.secondary} />}<Text style={styles.bonusBtnText}>{t("استلم Coins")}</Text></TouchableOpacity>
    </View>}
    {!user.verified && <View style={styles.verifyCard}><ShieldCheck size={18} color={colors.primary} /><Text style={styles.verifyText}>{t("وثّق حسابك أولاً لإتاحة مكافأة الترحيب بالـCoins إن كانت مفعلة.")}</Text></View>}

    <View style={styles.quickRow}>
      <TouchableOpacity onPress={() => nav.navigate("MyListings")} style={[styles.quickCard, { flex: 1 }]}><Sparkles size={22} color={colors.primary} /><Text style={styles.quickTitle}>{t("عزّز إعلاناً")}</Text><Text style={styles.quickSub}>{t("يُخصم من رصيد Coins فقط")}</Text></TouchableOpacity>
      <TouchableOpacity onPress={() => nav.navigate("StaticPage", { key: "refunds" })} style={[styles.quickCard, { flex: 1 }]}><ShieldCheck size={22} color="#B7791F" /><Text style={styles.quickTitle}>{t("سياسة الاسترداد ونقاط Coins")}</Text><Text style={styles.quickSub}>{fill(t("صلاحية Coins: {days} يوماً من تاريخ كسبها، وننبّهك قبل انتهائها."), { days: coins?.expiry_days ?? config.coins_expiry_days })}</Text></TouchableOpacity>
    </View>

    <LedgerSection title={t("سجل Coins")} sub={t("الحركات المُضافة إلى رصيدك والمخصومة منه")} rows={coins?.ledger || []} loading={loading} locale={locale} emptyText={coins ? t("لا توجد حركات Coins بعد") : t("تعذر تحميل سجل Coins")} t={t} />
  </ScrollView>;
}

function EarnRow({ icon: Icon, text }) {
  return <View style={{ flexDirection: "row", gap: 8, marginBottom: 8 }}><Icon size={16} color={colors.primary} style={{ marginTop: 2 }} /><Text style={{ flex: 1, fontSize: 12, lineHeight: 18, color: colors.text }}>{text}</Text></View>;
}

function LedgerSection({ title, sub, rows, loading, locale, emptyText, t }) {
  return <View style={[styles.txWrap, { marginTop: 14 }]}><View style={styles.txHead}><Text style={styles.txHeadText}>{title}</Text><Text style={styles.txHeadSub}>{sub}</Text></View>{loading ? <ActivityIndicator color={colors.primary} style={{ padding: 24 }} /> : rows.length === 0 ? <Text style={styles.emptyText}>{emptyText}</Text> : rows.map((tx, i) => <LedgerRow key={tx.id || i} tx={tx} locale={locale} last={i === rows.length - 1} t={t} />)}</View>;
}

function LedgerRow({ tx, locale, last, t }) {
  const positive = Number(tx.amount || 0) > 0;
  const labelKey = purposeLabelKey(tx);
  const description = labelKey ? t(labelKey) : (tx.description || tx.purpose || tx.type || "—");
  return <View style={[styles.txRow, last && { borderBottomWidth: 0 }]} testID={`tx-${tx.id}`}><View style={[styles.txIcon, { backgroundColor: positive ? "#D1FAE5" : "#FEE2E2" }]}>{positive ? <TrendingUp size={16} color="#10B981" /> : <TrendingDown size={16} color="#EF4444" />}</View><View style={{ flex: 1, minWidth: 0 }}><Text style={styles.txDesc} numberOfLines={1}>{description}</Text><Text style={styles.txDate}>{tx.created_at ? new Date(tx.created_at).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }) : ""}{positive ? ` · ${t("مُضافة إلى الرصيد")}` : ""}</Text></View><Text style={[styles.txAmount, { color: positive ? "#10B981" : "#EF4444" }]}>{positive ? "+" : ""}{Number(tx.amount || 0).toLocaleString(locale)}</Text></View>;
}

const styles = StyleSheet.create({
  centerWrap: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 },
  guestText: { color: colors.textMuted, fontSize: 14 }, signInBtn: { backgroundColor: colors.primary, borderRadius: 999, paddingHorizontal: 22, paddingVertical: 10 }, signInText: { color: "#fff", fontSize: 13, fontWeight: "800" },
  coinsCard: { backgroundColor: "#FFF8DD", borderWidth: 1, borderColor: "#F7D98A", borderRadius: 24, padding: 18 }, coinsRow: { flexDirection: "row", alignItems: "center", gap: 6 }, coinsLabel: { color: colors.text, fontSize: 13, fontWeight: "800" }, coinsBalance: { color: "#9A6A00", fontSize: 36, fontWeight: "900", marginTop: 6 }, coinsSub: { color: colors.textMuted, fontSize: 11, lineHeight: 17, marginTop: 4 },
  levelBadge: { marginStart: "auto", backgroundColor: "rgba(245,158,11,0.15)", color: "#B45309", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3, fontSize: 11, fontWeight: "800", overflow: "hidden" },
  sectionCard: { marginTop: 12, backgroundColor: colors.surface, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 14 },
  sectionHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  sectionTitle: { fontSize: 13, fontWeight: "900", color: colors.text },
  sectionSub: { fontSize: 11, lineHeight: 17, color: colors.textMuted, marginTop: 4 },
  levelText: { fontSize: 12, fontWeight: "800", color: "#B45309" },
  progressTrack: { height: 10, borderRadius: 999, backgroundColor: colors.border, overflow: "hidden" },
  progressFill: { height: "100%", borderRadius: 999, backgroundColor: "#F59E0B" },
  pendingAmount: { fontSize: 20, fontWeight: "900", color: colors.text },
  expiryCard: { marginTop: 12, backgroundColor: "rgba(245,158,11,0.10)", borderWidth: 1, borderColor: "rgba(245,158,11,0.45)", borderRadius: 16, padding: 13, flexDirection: "row", gap: 9, alignItems: "center" },
  expiryBtn: { backgroundColor: "#F59E0B", borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7 }, expiryBtnText: { color: "#fff", fontWeight: "800", fontSize: 11 },
  ctaPrimary: { backgroundColor: colors.primary, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 }, ctaPrimaryText: { color: "#fff", fontWeight: "800", fontSize: 12 },
  ctaGhost: { borderWidth: 1, borderColor: colors.border, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 }, ctaGhostText: { color: colors.text, fontWeight: "800", fontSize: 12 },
  bonusCard: { marginTop: 12, backgroundColor: colors.surface, borderRadius: 18, borderWidth: 2, borderStyle: "dashed", borderColor: colors.accent, padding: 14, flexDirection: "row", alignItems: "center", gap: 12 }, bonusIcon: { width: 44, height: 44, borderRadius: 999, backgroundColor: "rgba(255,209,102,0.18)", alignItems: "center", justifyContent: "center" }, bonusTitle: { fontSize: 13, fontWeight: "800", color: colors.text }, bonusSub: { fontSize: 11, color: colors.textMuted, marginTop: 1 }, bonusBtn: { backgroundColor: colors.accent, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8, flexDirection: "row", alignItems: "center", gap: 5 }, bonusBtnText: { color: colors.secondary, fontWeight: "800", fontSize: 12 },
  verifyCard: { marginTop: 12, backgroundColor: colors.surface, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 13, flexDirection: "row", gap: 9, alignItems: "center" }, verifyText: { flex: 1, color: colors.textMuted, fontSize: 11, lineHeight: 17 },
  quickRow: { flexDirection: "row", gap: 10, marginTop: 12 }, quickCard: { backgroundColor: colors.surface, borderRadius: 18, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 4 }, quickTitle: { fontSize: 13, fontWeight: "800", color: colors.text, marginTop: 4 }, quickSub: { fontSize: 10, color: colors.textMuted, lineHeight: 15 },
  errorCard: { marginTop: 12, backgroundColor: "#FEF2F2", borderWidth: 1, borderColor: "#FECACA", borderRadius: 16, padding: 14, flexDirection: "row", alignItems: "center", gap: 12 }, errorText: { flex: 1, color: "#B91C1C", fontSize: 12, lineHeight: 18 }, retryText: { color: "#B91C1C", fontWeight: "900", fontSize: 12 },
  txWrap: { backgroundColor: colors.surface, borderRadius: 18, borderWidth: 1, borderColor: colors.border, overflow: "hidden" }, txHead: { paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: 1, borderColor: colors.border }, txHeadText: { fontSize: 13, fontWeight: "800", color: colors.text }, txHeadSub: { fontSize: 10, color: colors.textMuted, marginTop: 1 }, emptyText: { padding: 24, textAlign: "center", color: colors.textMuted, fontSize: 12 }, txRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: 1, borderColor: colors.border }, txIcon: { width: 36, height: 36, borderRadius: 999, alignItems: "center", justifyContent: "center" }, txDesc: { fontSize: 13, fontWeight: "700", color: colors.text }, txDate: { fontSize: 10, color: colors.textMuted, marginTop: 1 }, txAmount: { fontSize: 15, fontWeight: "900" },
});
