import { useCallback, useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
  ActivityIndicator, RefreshControl, ScrollView, Share,
  StyleSheet, Text, TouchableOpacity, View,
} from "react-native";
import { Coins as CoinsIcon, Gift, Share2, Sparkles, Users } from "lucide-react-native";
import api from "../api";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import { SITE_URL } from "../siteConfig";
import {
  fill, inviteLink, mergeLedgerPage, normalizeCoinsMe,
  normalizeEconomyConfig, normalizeLedgerPage, normalizeReferral,
  purposeLabelKey,
} from "../earnedCoins";
import { colors } from "../theme";
import { AnimatedNumber } from "../components/ui/motion";

// Earned-only coins + referral screen (NOT a wallet; mobile twin of
// web CoinsPage): balance, ledger, invite link/code, referral counts
// and the exact server-defined reward. No purchase/top-up/payment UI.
export default function CoinsScreen({ navigation }) { 
  const { user } = useAuth();
  const { t, lang } = useI18n();
  const { palette } = useThemeMode();
  const styles = makeStyles_styles(palette);
  const locale = { ar: "ar-SA", en: "en-US", fr: "fr-FR", ur: "ur-PK", hi: "hi-IN", bn: "bn-BD" }[lang] || "en-US";
  const num = (v) => Number(v || 0).toLocaleString(locale);
  const dateTime = (iso) => (iso
    ? new Date(iso).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }) : "");

  const [coins, setCoins] = useState(null);
  const [referral, setReferral] = useState(null);
  const [ledger, setLedger] = useState(null);
  const [ledgerTotal, setLedgerTotal] = useState(0);
  const [ledgerBusy, setLedgerBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const seqRef = useRef(0);

  const load = useCallback(async (showSpinner = true) => {
    if (!user) return;
    const seq = ++seqRef.current;
    if (showSpinner) setLoading(true);
    const [coinsRes, referralRes, ledgerRes] = await Promise.allSettled([
      api.get("/coins/me"),
      api.get("/referral/me"),
      api.get("/coins/ledger", { params: { limit: 50, offset: 0 } }),
    ]);
    if (seq !== seqRef.current) return;
    let normalized = coinsRes.status === "fulfilled"
      ? normalizeCoinsMe(coinsRes.value?.data) : null;
    const ref = referralRes.status === "fulfilled"
      ? normalizeReferral(referralRes.value?.data) : null;
    if (normalized && normalized.rewardCoins === null && ref?.rewardCoins != null) {
      normalized = { ...normalized, rewardCoins: ref.rewardCoins,
        inviteeRewardCoins: normalized.inviteeRewardCoins ?? ref.inviteeRewardCoins };
    }
    if (normalized && normalized.rewardCoins === null) {
      try {
        const cfg = normalizeEconomyConfig((await api.get("/economy/config")).data);
        if (seq !== seqRef.current) return;
        normalized = { ...normalized, rewardCoins: cfg.rewardCoins,
          inviteeRewardCoins: normalized.inviteeRewardCoins ?? cfg.inviteeRewardCoins };
      } catch (_) { /* reward unknown: shown as — */ }
    }
    setCoins(normalized);
    setReferral(ref);
    const ledgerPage = ledgerRes.status === "fulfilled"
      ? normalizeLedgerPage(ledgerRes.value?.data) : null;
    setLedger(ledgerPage ? ledgerPage.items : null);
    setLedgerTotal(ledgerPage ? ledgerPage.total : 0);
    setLoadError(!normalized && !ref);
    setLoading(false);
    setRefreshing(false);
  }, [user]);

  useEffect(() => { load(); }, [load]);

  if (!user) {
    return (
      <View testID="coins-guest" style={[styles.center, { backgroundColor: palette.bg }]}>
        <CoinsIcon size={44} color={palette.textMuted} />
        <Text style={[styles.guestText, { color: palette.textMuted }]}>
          {t("سجّل دخولك لعرض عملاتك المكتسبة ودعواتك")}
        </Text>
        <TouchableOpacity testID="coins-guest-login-btn" accessibilityRole="button"
          accessibilityLabel={t("تسجيل الدخول")}
          onPress={() => { try { navigation?.navigate?.("Login", { returnTo: "Coins" }); } catch (_) {} }}
          style={[styles.primaryBtn, { backgroundColor: palette.primary }]}>
          <Text style={styles.primaryBtnText}>{t("تسجيل الدخول")}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const link = inviteLink(referral, SITE_URL);
  const shareLink = async () => {
    if (!link) return;
    try {
      await Share.share({ message: link, url: link });
    } catch (_) {
      try { showFeedback(t("خطأ"), t("تعذر نسخ رابط الدعوة")); } catch (_) {}
    }
  };

  const loadMoreLedger = async () => {
    if (ledgerBusy || !ledger || ledger.length >= ledgerTotal) return;
    setLedgerBusy(true);
    try {
      const { data } = await api.get("/coins/ledger",
        { params: { limit: 50, offset: ledger.length } });
      const page = normalizeLedgerPage(data);
      setLedger((prev) => mergeLedgerPage(prev, page.items));
      setLedgerTotal(page.total);
    } catch (_) {
      try {
        showFeedback(t("خطأ"),
          t("تعذر تحميل بيانات العملات والدعوات. حاول مرة أخرى."));
      } catch (_) {}
    } finally { setLedgerBusy(false); }
  };
  const durationLabel = (hours) => (hours % 24 === 0
    ? fill(t("{n} يوم"), { n: num(hours / 24) })
    : fill(t("{n} ساعة"), { n: num(hours) }));

  return (
    <ScrollView testID="coins-screen" style={{ backgroundColor: palette.bg }}
      contentContainerStyle={styles.content}
      refreshControl={(
        <RefreshControl refreshing={refreshing}
          onRefresh={() => { setRefreshing(true); load(false); }} />
      )}>
      <Text style={[styles.h1, { color: palette.text }]}>{t("العملات المكتسبة والدعوات")}</Text>
      <Text style={[styles.sub, { color: palette.textMuted }]}>
        {t("عملات مكتسبة فقط بالإحالة والدعوة — لا شراء ولا شحن ولا محفظة نقدية.")}
      </Text>

      {loadError && (
        <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.notify }]}
          accessibilityRole="alert" testID="coins-load-error">
          <Text style={{ color: palette.text }}>
            {t("تعذر تحميل بيانات العملات والدعوات. حاول مرة أخرى.")}
          </Text>
          <TouchableOpacity accessibilityRole="button" onPress={() => load()}
            style={[styles.primaryBtn, { backgroundColor: palette.primary, marginTop: 10, alignSelf: "flex-start" }]}>
            <Text style={styles.primaryBtnText}>{t("إعادة المحاولة")}</Text>
          </TouchableOpacity>
        </View>
      )}

      <View style={[styles.balanceCard, { borderColor: palette.warningBg }]} testID="coins-balance-card">
        <View style={styles.row}>
          <CoinsIcon size={22} color={palette.warning} />
          <Text style={{ color: palette.text }}>{t("رصيد العملات المكتسبة")}</Text>
        </View>
        {loading || coins?.balance == null ? (
          <Text style={styles.balance} testID="coins-balance">—</Text>
        ) : (
          <AnimatedNumber value={coins.balance} locale={locale}
                          style={styles.balance} testID="coins-balance"
                          accessibilityLabel={num(coins.balance)} />
        )}
        {coins?.expiringSoonAmount > 0 && coins.expiringSoonAt ? (
          <Text testID="coins-expiring-soon"
            style={{ color: palette.text, fontSize: 12, marginTop: 4 }}>
            {fill(t("{n} عملة مكتسبة تنتهي صلاحيتها في {date}"),
              { n: num(coins.expiringSoonAmount),
                date: dateTime(coins.expiringSoonAt) })}
          </Text>
        ) : null}
        <TouchableOpacity testID="coins-upgrade-link" accessibilityRole="button"
          accessibilityLabel={t("ترقية الإعلان بالعملات المكتسبة")}
          onPress={() => { try { navigation?.navigate?.("MyListings"); } catch (_) {} }}
          style={styles.upgradeBtn}>
          <Sparkles size={18} color={palette.onWarning} />
          <Text style={[styles.primaryBtnText, { color: palette.onWarning }]}>{t("ترقية الإعلان بالعملات المكتسبة")}</Text>
        </TouchableOpacity>
      </View>

      {coins?.packages?.length > 0 ? (
        <View style={[styles.card,
          { backgroundColor: palette.surface, borderColor: palette.border }]}
          testID="coins-packages">
          <Text style={[styles.h2, { color: palette.text }]}>
            {t("اختر باقة التمييز")}
          </Text>
          <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
            {coins.packages.map((pkg) => (
              <View key={pkg.id} testID={`coins-package-${pkg.id}`}
                style={{ flex: 1, borderWidth: 1, borderRadius: 16,
                  padding: 10, alignItems: "center",
                  borderColor: palette.border,
                  backgroundColor: palette.surfaceElevated }}>
                <Text style={{ color: palette.text, fontWeight: "900" }}>
                  {durationLabel(pkg.duration_hours)}
                </Text>
                <Text style={{ color: palette.textMuted, fontSize: 12,
                  marginTop: 4, textAlign: "center" }}>
                  {fill(t("تكلفة الباقة: {n} عملة"), { n: num(pkg.cost) })}
                </Text>
                {coins.balance != null && coins.balance < pkg.cost ? (
                  <Text style={{ color: palette.danger, fontSize: 12,
                    marginTop: 4, textAlign: "center" }}>
                    {t("رصيدك غير كافٍ لهذه الباقة. ادعُ أصدقاءك لكسب المزيد.")}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
        </View>
      ) : null}

      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="referral-card">
        <View style={styles.row}>
          <Gift size={22} color={palette.primary} />
          <Text style={[styles.h2, { color: palette.text }]}>{t("رابط الدعوة")}</Text>
        </View>
        <View style={[styles.row, { marginTop: 10 }]}>
          <Users size={18} color={palette.primary} />
          <Text style={{ color: palette.text, flex: 1 }} testID="referral-reward">
            {coins?.rewardCoins != null
              ? fill(t("مكافأة الدعوة المؤهلة: {n} عملة لك"), { n: num(coins.rewardCoins) })
              : "—"}
            {coins?.inviteeRewardCoins > 0
              ? ` · ${fill(t("ومكافأة صديقك: {n} عملة"), { n: num(coins.inviteeRewardCoins) })}`
              : ""}
          </Text>
        </View>
        <Text style={{ color: palette.text, marginTop: 8 }} testID="referral-counts">
          {t("عدد الإحالات")}: {referral ? num(referral.invitedCount) : "—"}
          {referral?.qualifiedCount != null
            ? ` · ${t("إحالات مؤهلة")}: ${num(referral.qualifiedCount)}` : ""}
        </Text>
        {!!referral?.code && (
          <Text style={{ color: palette.textMuted, marginTop: 8 }}>
            {t("كود الدعوة")}:{" "}
            <Text style={{ color: palette.primaryText, fontWeight: "900" }} testID="referral-code">
              {referral.code}
            </Text>
          </Text>
        )}
        <View style={[styles.linkBox, { backgroundColor: palette.surfaceElevated, borderColor: palette.border }]}>
          <Text numberOfLines={1} style={{ color: palette.text, fontSize: 12 }} testID="referral-link">
            {link || "—"}
          </Text>
        </View>
        <TouchableOpacity testID="share-referral-link-btn" accessibilityRole="button"
          accessibilityLabel={t("مشاركة رابط الدعوة")} disabled={!link}
          accessibilityState={{ disabled: !link }}
          onPress={shareLink}
          style={[styles.primaryBtn, { backgroundColor: palette.primary, marginTop: 10 },
            !link && { opacity: 0.5 }]}>
          <Share2 size={18} color={palette.onPrimary} />
          <Text style={styles.primaryBtnText}>{t("مشاركة رابط الدعوة")}</Text>
        </TouchableOpacity>
      </View>

      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border, padding: 0, overflow: "hidden" }]} testID="coins-ledger">
        <Text style={[styles.h2, { color: palette.text, padding: 16, paddingBottom: 8 }]}>
          {t("سجل العملات المكتسبة")}
        </Text>
        {loading ? (
          <ActivityIndicator size="large" color={palette.primary} style={{ marginVertical: 24 }} />
        ) : !ledger ? (
          <Text style={[styles.empty, { color: palette.textMuted }]}>
            {t("تعذر تحميل بيانات العملات والدعوات. حاول مرة أخرى.")}
          </Text>
        ) : ledger.length === 0 ? (
          <Text style={[styles.empty, { color: palette.textMuted }]}>{t("لا توجد حركات بعد")}</Text>
        ) : ledger.map((tx) => (
          <View key={tx.id} testID={`coins-tx-${tx.id}`}
            style={[styles.txRow, { borderTopColor: palette.border }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: palette.text, fontWeight: "700" }} numberOfLines={1}>
                {t(purposeLabelKey(tx))}
              </Text>
              <Text style={{ color: palette.textMuted, fontSize: 12 }}>{dateTime(tx.createdAt)}</Text>
            </View>
            <Text style={{ fontWeight: "900", fontSize: 16,
              color: tx.amount > 0 ? colors.success : colors.danger }}>
              {tx.amount > 0 ? "+" : ""}{num(tx.amount)}
            </Text>
          </View>
        ))}
        {ledger && ledger.length < ledgerTotal ? (
          <View style={{ padding: 12, alignItems: "center" }}>
            <TouchableOpacity testID="coins-ledger-more"
              accessibilityRole="button"
              accessibilityLabel={t("عرض المزيد")}
              accessibilityState={{ disabled: ledgerBusy, busy: ledgerBusy }}
              disabled={ledgerBusy} onPress={loadMoreLedger}
              style={[styles.primaryBtn,
                { backgroundColor: palette.primary },
                ledgerBusy && { opacity: 0.5 }]}>
              <Text style={styles.primaryBtnText}>
                {ledgerBusy ? t("جاري التحميل...") : t("عرض المزيد")}
              </Text>
            </TouchableOpacity>
            <Text style={{ color: palette.textMuted, fontSize: 12,
              marginTop: 6 }}>
              {num(ledger.length)} / {num(ledgerTotal)}
            </Text>
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

const makeStyles_styles = (palette) => StyleSheet.create({
  content: { padding: 16, paddingBottom: 120 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 },
  guestText: { fontSize: 16, fontWeight: "700", textAlign: "center" },
  h1: { fontSize: 20, fontWeight: "900", marginBottom: 4 },
  h2: { fontSize: 16, fontWeight: "900" },
  sub: { fontSize: 12, lineHeight: 18, marginBottom: 16 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  card: { borderWidth: 1, borderRadius: 20, padding: 16, marginBottom: 16 },
  balanceCard: {
    borderWidth: 1, borderRadius: 24, padding: 20, marginBottom: 16,
    backgroundColor: palette.warningBg,
  },
  balance: { fontSize: 42, fontWeight: "900", color: palette.warning, marginVertical: 6 },
  upgradeBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center",
    gap: 6, alignSelf: "flex-start", minHeight: 48,
    backgroundColor: palette.warning, borderRadius: 999, paddingHorizontal: 16,
    paddingVertical: 10, marginTop: 8,
  },
  primaryBtn: {
    flexDirection: "row", alignItems: "center", justifyContent: "center",
    gap: 6, alignSelf: "flex-start", minHeight: 48,
    borderRadius: 999, paddingHorizontal: 18, paddingVertical: 10,
  },
  primaryBtnText: { color: palette.onPrimary, fontWeight: "700", fontSize: 14 },
  linkBox: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, marginTop: 12 },
  empty: { textAlign: "center", fontSize: 12, padding: 24 },
  txRow: {
    flexDirection: "row", alignItems: "center", gap: 12,
    paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1,
  },
});
