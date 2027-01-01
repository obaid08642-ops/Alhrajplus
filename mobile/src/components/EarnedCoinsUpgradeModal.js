import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text,
  TouchableOpacity, View,
} from "react-native";
import { Sparkles, X } from "lucide-react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
import {
  fill, featuredState, newIdempotencyKey, normalizeCoinsMe,
  normalizeEconomyConfig, normalizeSpendResult, spendPayload,
} from "../earnedCoins";
import { colors } from "../theme";
import { fetchBoostQuote } from "../routeParity";
import Animated from "react-native-reanimated";
import { useSheetEntrance } from "./ui/motion";

// Upgrade/featuring modal paid ONLY with referral-earned coins (mobile
// twin of web EarnedCoinsUpgradeDialog): pick a server package, see
// cost + balance before/after + feature end, confirm with a stable
// idempotency key per attempt. No buy/top-up path; insufficient
// balance points at the Coins (invite) screen.
export default function EarnedCoinsUpgradeModal({ listing, visible, onClose, onDone, onOpenCoins }) { 
  const { t, lang } = useI18n();
  const { palette } = useThemeMode();
  const styles = makeStyles_styles(palette);
  const locale = { ar: "ar-SA", en: "en-US", fr: "fr-FR", ur: "ur-PK", hi: "hi-IN", bn: "bn-BD" }[lang] || "en-US";
  const num = (v) => Number(v || 0).toLocaleString(locale);
  const dateTime = (iso) => (iso
    ? new Date(iso).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }) : "");
  const { backdropStyle, sheetStyle } = useSheetEntrance(Boolean(visible));

  const [coins, setCoins] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [productId, setProductId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(null);
  const [quote, setQuote] = useState(null);
  const keyRef = useRef("");
  const busyRef = useRef(false);

  const current = featuredState(listing);

  useEffect(() => {
    if (!visible) return undefined;
    let active = true;
    setLoading(true);
    setLoadError(false);
    setDone(null);
    setError("");
    keyRef.current = "";
    (async () => {
      try {
        // Advisory server quote parity with web dialog.
        const q = await fetchBoostQuote(api, listing?.id);
        if (active && q) setQuote(q);
        const { data } = await api.get("/coins/me");
        let normalized = normalizeCoinsMe(data);
        if (normalized && !normalized.packages.length) {
          try {
            const cfg = normalizeEconomyConfig((await api.get("/economy/config")).data);
            normalized = { ...normalized, packages: cfg.packages };
          } catch (_) { /* honest empty state */ }
        }
        if (!active) return;
        if (!normalized) { setLoadError(true); return; }
        setCoins(normalized);
        setProductId(normalized.packages[0]?.id || "");
      } catch (_) {
        if (active) setLoadError(true);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [visible]);

  const product = coins?.packages.find((p) => p.id === productId) || null;
  const balance = coins?.balance ?? null;
  const insufficient = Boolean(product && balance !== null && balance < product.cost);
  const endsAt = product
    ? new Date(Date.now() + product.duration_hours * 3600 * 1000).toISOString() : "";

  const durationLabel = (hours) => (hours === 1 ? t("ساعة واحدة")
    : hours === 2 ? t("ساعتان")
      : hours % 24 === 0 ? fill(t("{n} يوم"), { n: hours / 24 })
        : fill(t("{n} ساعة"), { n: hours }));

  const confirm = async () => {
    if (!product || insufficient || balance === null || busyRef.current) return;
    if (!keyRef.current) keyRef.current = newIdempotencyKey("coins_spend");
    const payload = spendPayload(listing?.id, product, keyRef.current);
    if (!payload) { setError(t("تعذر إتمام الترقية. لم يُخصم شيء — حاول مرة أخرى.")); return; }
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const { data } = await api.post("/coins/spend", payload);
      const result = normalizeSpendResult(data, { cost: product.cost, productId: product.id });
      setDone(result);
      onDone?.(result);
    } catch (e) {
      const detail = e?.response?.data?.detail;
      setError(typeof detail === "string" && detail.trim()
        ? detail.slice(0, 300)
        : t("تعذر إتمام الترقية. لم يُخصم شيء — حاول مرة أخرى."));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal visible={Boolean(visible)} transparent animationType="none" onRequestClose={onClose}>
      <View style={[styles.backdrop, { backgroundColor: "transparent" }]}>
        <Animated.View style={[{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0, backgroundColor: palette.mediaOverlay }, backdropStyle]}>
          <Pressable accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={onClose} style={{ flex: 1 }} />
        </Animated.View>
        <Animated.View style={[styles.sheet, { backgroundColor: palette.surface }, sheetStyle]} testID="earned-coins-upgrade-modal">
          <ScrollView>
            <View style={styles.headerRow}>
              <Sparkles size={22} color={palette.warning} />
              <Text style={[styles.title, { color: palette.text }]}>{t("ترقية الإعلان بالعملات المكتسبة")}</Text>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={onClose} style={styles.iconBtn}>
                <X size={20} color={palette.textMuted} />
              </TouchableOpacity>
            </View>
            <Text style={[styles.sub, { color: palette.textMuted }]}>
              {t("عملات مكتسبة فقط بالإحالة والدعوة — لا شراء ولا شحن ولا محفظة نقدية.")}
            </Text>

            {quote?.isBoosted && !done && (
              <View style={styles.notice} testID="earned-coins-boost-quote">
                <Text style={[styles.noticeText, { color: palette.text }]}>
                  {quote.boostedUntil
                    ? fill(t("الإعلان مميز حالياً حتى {date}"), { date: dateTime(quote.boostedUntil) })
                    : t("إعلان مميز بالعملات المكتسبة")}
                </Text>
              </View>
            )}
            {current.featured && !done && (
              <View style={styles.notice} testID="earned-coins-already-featured">
                <Text style={[styles.noticeText, { color: palette.text }]}>
                  {current.until
                    ? fill(t("الإعلان مميز حالياً حتى {date}"), { date: dateTime(current.until) })
                    : t("إعلان مميز بالعملات المكتسبة")}
                </Text>
              </View>
            )}

            {loading ? (
              <ActivityIndicator size="large" color={palette.primary} style={{ marginVertical: 24 }} />
            ) : loadError || !coins ? (
              <View style={styles.notice} accessibilityRole="alert">
                <Text style={[styles.noticeText, { color: palette.text }]}>
                  {t("تعذر تحميل بيانات العملات والدعوات. حاول مرة أخرى.")}
                </Text>
              </View>
            ) : done ? (
              <View testID="earned-coins-upgrade-done" style={{ gap: 6 }}>
                <Text style={[styles.doneTitle]}>{t("تمت ترقية إعلانك بالعملات المكتسبة")}</Text>
                {!!done.featuredUntil && (
                  <Text style={{ color: palette.text }}>
                    {fill(t("ينتهي التمييز في {date}"), { date: dateTime(done.featuredUntil) })}
                  </Text>
                )}
                {done.balanceAfter !== null && (
                  <Text style={{ color: palette.text }}>
                    {fill(t("رصيدك بعد الترقية: {n} عملة"), { n: num(done.balanceAfter) })}
                  </Text>
                )}
              </View>
            ) : coins.packages.length === 0 ? (
              <View style={styles.notice}>
                <Text style={[styles.noticeText, { color: palette.text }]}>
                  {t("لا توجد باقات تمييز متاحة حالياً.")}
                </Text>
              </View>
            ) : (
              <>
                <Text style={[styles.sectionLabel, { color: palette.text }]}>{t("اختر باقة التمييز")}</Text>
                <View style={styles.packageRow} accessibilityRole="radiogroup">
                  {coins.packages.map((p) => (
                    <TouchableOpacity key={p.id} accessibilityRole="radio"
                      accessibilityState={{ checked: productId === p.id }}
                      testID={`earned-coins-package-${p.id}`}
                      onPress={() => { setProductId(p.id); keyRef.current = ""; setError(""); }}
                      style={[styles.packageBtn,
                        { borderColor: productId === p.id ? colors.warning : palette.border,
                          backgroundColor: productId === p.id ? colors.warningBg : palette.surfaceElevated }]}>
                      <Text style={[styles.packageName, { color: palette.text }]}>
                        {p.name || `${p.kind === "boost" ? t("ترقية الظهور") : p.kind === "feature" ? t("تمييز الإعلان") : ""}${p.kind ? " · " : ""}${durationLabel(p.duration_hours)}`}
                      </Text>
                      <Text style={[styles.packageCost, { color: palette.textMuted }]}>
                        {fill(t("تكلفة الباقة: {n} عملة"), { n: num(p.cost) })}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
                {product && (
                  <View style={{ gap: 4 }} testID="earned-coins-quote">
                    <Text style={{ color: palette.text }}>
                      {fill(t("تكلفة الباقة: {n} عملة"), { n: num(product.cost) })}
                    </Text>
                    {balance !== null && (
                      <>
                        <Text style={{ color: palette.textMuted }}>
                          {fill(t("رصيدك قبل الترقية: {n} عملة"), { n: num(balance) })}
                        </Text>
                        <Text style={{ color: palette.textMuted }}>
                          {fill(t("رصيدك بعد الترقية: {n} عملة"), { n: num(Math.max(0, balance - product.cost)) })}
                        </Text>
                      </>
                    )}
                    <Text style={{ color: palette.textMuted }}>
                      {fill(t("ينتهي التمييز في {date}"), { date: dateTime(endsAt) })}
                    </Text>
                  </View>
                )}
                {insufficient && (
                  <View style={styles.notice} testID="earned-coins-insufficient" accessibilityRole="alert">
                    <Text style={[styles.noticeText, { color: palette.text }]}>
                      {t("رصيدك غير كافٍ لهذه الباقة. ادعُ أصدقاءك لكسب المزيد.")}
                    </Text>
                    {!!onOpenCoins && (
                      <TouchableOpacity accessibilityRole="button" onPress={onOpenCoins} style={{ marginTop: 6 }}>
                        <Text style={{ color: palette.primaryText, fontWeight: "800" }}>{t("رابط الدعوة")}</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                )}
              </>
            )}

            {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}

            <View style={styles.actions}>
              <TouchableOpacity accessibilityRole="button" onPress={onClose}
                style={[styles.cancelBtn, { borderColor: palette.border }]}>
                <Text style={{ color: palette.text, fontWeight: "700" }}>{done ? t("إغلاق") : t("إلغاء")}</Text>
              </TouchableOpacity>
              {!done && (
                <TouchableOpacity accessibilityRole="button" onPress={confirm}
                  disabled={busy || loading || !product || insufficient || balance === null}
                  accessibilityState={{ disabled: busy || loading || !product || insufficient || balance === null, busy }}
                  testID="earned-coins-confirm-btn"
                  style={[styles.confirmBtn,
                    (busy || loading || !product || insufficient || balance === null) && { opacity: 0.5 }]}>
                  {busy
                    ? <ActivityIndicator color={palette.onWarning} />
                    : <Text style={styles.confirmText}>{t("أكّد الترقية")}</Text>}
                </TouchableOpacity>
              )}
            </View>
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

const makeStyles_styles = (palette) => StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: palette.mediaOverlay, justifyContent: "flex-end", padding: 12 },
  sheet: { borderRadius: 24, padding: 20, maxHeight: "92%" },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 4 },
  title: { flex: 1, fontSize: 16, fontWeight: "900" },
  iconBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  sub: { fontSize: 12, lineHeight: 18, marginBottom: 14 },
  notice: {
    borderRadius: 16, borderWidth: 1, borderColor: palette.warningBg,
    backgroundColor: palette.warningBg, padding: 12, marginBottom: 12,
  },
  noticeText: { fontSize: 12, lineHeight: 18 },
  sectionLabel: { fontSize: 14, fontWeight: "700", marginBottom: 8 },
  packageRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 14 },
  packageBtn: {
    flexGrow: 1, flexBasis: "30%", borderWidth: 2, borderRadius: 16,
    paddingHorizontal: 8, paddingVertical: 12, alignItems: "center",
  },
  packageName: { fontSize: 14, fontWeight: "700" },
  packageCost: { fontSize: 12, marginTop: 2, textAlign: "center" },
  doneTitle: { color: palette.success, fontWeight: "700", fontSize: 16 },
  error: { color: palette.danger, fontSize: 12, marginTop: 10 },
  actions: { flexDirection: "row", gap: 8, marginTop: 18 },
  cancelBtn: {
    flex: 1, borderWidth: 1, borderRadius: 999, paddingVertical: 12,
    alignItems: "center",
  },
  confirmBtn: {
    flex: 2, borderRadius: 999, paddingVertical: 12, alignItems: "center",
    backgroundColor: palette.warning,
  },
  confirmText: { color: palette.onWarning, fontWeight: "700", fontSize: 14 },
});
