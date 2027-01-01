/**
 * S09 «بياناتي وشاراتي وخصوصيتي» — mobile twin of web // i18n-allow: S09 assertion/matcher/comment
 * MyTrustDataPanel: each badge with written meaning, expiry, and
 * cancel/delete path; only real actions, missing self-service
 * deletion stated honestly.
 */
import { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, TouchableOpacity } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { ShieldCheck } from "lucide-react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { useAuth } from "../AuthContext";
import { useThemeMode } from "../ThemeContext";
import { colors, radius, shadow } from "../theme";
import {
  normalizeSellerTrust, trustMeaningLines, kycLockState,
  IDENTITY_BLOCKED_MEANING_KEY, KYC_LOCKED_REASON_KEY,
} from "../trust";
import { fetchMyTrustBadges } from "../routeParity";

const safeGet = (o, k) => { try { return o?.[k]; } catch { return undefined; } };
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const safeSet = (fn, v) => { try { if (typeof fn === "function") fn(v); } catch { /* degrade */ } };
const dateTextOf = (v) => {
  if (typeof v !== "string" && typeof v !== "number") return "";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
};
const colorOf = (palette, key, fallback) => {
  const v = safeGet(palette, key);
  return typeof v === "string" && v ? v : fallback;
};

export default function MyTrustDataPanelMobile() {
  let navigation = null;
  try { navigation = useNavigation(); } catch { navigation = null; }
  const i18n = useI18n();
  const t = (key) => {
    try {
      const fn = safeGet(i18n, "t");
      const r = typeof fn === "function" ? fn.call(i18n, key) : key;
      return typeof r === "string" && r ? r.slice(0, 1000) : key;
    } catch { return key; }
  };
  const user = recOf(safeGet(useAuth(), "user"));
  const palette = recOf(safeGet(useThemeMode(), "palette"));
  const [trust, setTrust] = useState(null);
  const [kyc, setKyc] = useState(null);
  const [verification, setVerification] = useState(null);
  const [myBadges, setMyBadges] = useState(null);
  const seqRef = useRef(0);
  const signedIn = Object.keys(user).length > 0;

  useEffect(() => {
    if (!signedIn) return undefined;
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    const load = (path, setter) => {
      try {
        Promise.resolve(api.get(path)).then((res) => {
          if (seqRef.current === seq) {
            const data = safeGet(res, "data");
            safeSet(setter, data && typeof data === "object" && !Array.isArray(data) ? data : null);
          }
        }).catch(() => { if (seqRef.current === seq) safeSet(setter, null); });
      } catch { safeSet(setter, null); }
    };
    load("/users/me/trust", setTrust);
    load("/users/me/kyc", setKyc);
    load("/users/me/verification", setVerification);
    // Own-badges parity with web TrustPage (/trust/badges/me).
    fetchMyTrustBadges(api).then((b) => {
      if (seqRef.current === seq) safeSet(setMyBadges, b);
    });
    return () => { seqRef.current = seq + 1; };
  }, [signedIn]);

  if (!signedIn) return null;
  const phoneVerified = safeGet(user, "phone_verified") === true;
  const emailVerified = safeGet(user, "email_verified") === true;
  const identityVerified = safeGet(verification, "tier") === "identity"
    || safeGet(user, "verified") === true;
  const identityExpired = safeGet(verification, "identity_expired") === true;
  const identityExpiry = dateTextOf(safeGet(verification, "identity_expires_at"));
  const normTrust = normalizeSellerTrust(trust);
  const lock = kycLockState(kyc);
  const kycBadge = safeGet(kyc, "badge_active") === true;
  const kycPending = safeGet(kyc, "status") === "pending";
  const kycExpiry = dateTextOf(safeGet(kyc, "badge_expires_at"));
  const meaningOf = (id) => {
    const line = trustMeaningLines(trust).find((l) => l.id === id);
    return line ? t(line.key).replace("{n}", String(line.n ?? 0)) : "";
  };
  const text = colorOf(palette, "text", safeGet(colors, "text"));
  const muted = colorOf(palette, "textMuted", safeGet(colors, "textMuted"));

  const row = (testid, title, state, meaning, expiry, cancel) => (
    <View key={testid} testID={testid} style={[s.row, {
      backgroundColor: colorOf(palette, "surfaceElevated", safeGet(colors, "surfaceElevated")),
      borderColor: colorOf(palette, "border", safeGet(colors, "border")),
    }]}>
      <Text style={[s.rowTitle, { color: text }]}>
        {title}{state ? <Text style={[s.rowState, { color: muted }]}> — {state}</Text> : null}
      </Text>
      {!!meaning && <Text style={[s.body, { color: muted }]}>{meaning}</Text>}
      {!!expiry && (
        <Text style={[s.body, { color: muted }]}>
          <Text style={s.bold}>{t("الانتهاء:")}</Text> {expiry}
        </Text>
      )}
      {!!cancel && (
        <Text style={[s.body, { color: muted }]}>
          <Text style={s.bold}>{t("الإلغاء والحذف:")}</Text> {cancel}
        </Text>
      )}
    </View>
  );

  return (
    <View testID="my-trust-data-panel" style={[s.card, safeGet(shadow, "card"), {
      backgroundColor: colorOf(palette, "surface", safeGet(colors, "surface")),
    }]}>
      <View style={s.head}>
        <ShieldCheck size={24} color={safeGet(colors, "primary")} />
        <Text style={[s.title, { color: text }]}>{t("بياناتي وشاراتي وخصوصيتي")}</Text>
      </View>
      <Text style={[s.body, { color: muted }]}>
        {t("ما يظهر للآخرين وما يبقى خاصًا، ومعنى كل شارة ومتى تنتهي وكيف تلغيها أو تحذفها.")}
      </Text>
      {row("my-data-phone", t("جوال موثّق"),
        phoneVerified ? t("موثّق") : t("غير مؤكد بعد"),
        phoneVerified
          ? meaningOf("phone_verified")
            || t("هاتف مؤكد: أثبت صاحب الحساب امتلاك الرقم نفسه وقت التأكيد — لا يثبت هويته الرسمية")
          : t("تأكيد الهاتف يثبت امتلاك الرقم فقط، ولا يثبت هويتك الرسمية."),
        t("لا تاريخ انتهاء معلن؛ يبقى التأكيد مرتبطًا بهذا الرقم وينتهي عند تغيير الرقم حتى تؤكد الرقم الجديد"),
        t("إلغاء الظهور: أخفِ رقمك عن المشترين من زر إظهار/إخفاء الجوال أعلاه. حذف الرقم نفسه غير متاح ذاتيًا حاليًا؛ تغيير الرقم يلغي تأكيد الرقم القديم."))}
      {row("my-data-email", t("بريد موثّق"),
        emailVerified ? t("موثّق") : t("غير مؤكد بعد"),
        t("بريد مؤكد: أثبت صاحب الحساب الوصول إلى بريده — لا يثبت هويته الرسمية"),
        t("يبقى مرتبطًا ببريدك الحالي وينتهي عند تغيير البريد حتى تؤكد البريد الجديد"),
        t("تغيير البريد من إعدادات الحساب يلغي تأكيد البريد القديم تلقائيًا."))}
      {row("my-data-identity", t("هوية موثّقة"),
        identityVerified || kycBadge ? t("موثّق")
          : identityExpired ? t("انتهى توثيق الهوية") : t("غير مؤكد بعد"),
        identityVerified || kycBadge
          ? t("هوية رسمية رُوجعت مستنداتها وقت المراجعة — ليست ضمانًا للبائع أو لأي صفقة")
          : `${t(IDENTITY_BLOCKED_MEANING_KEY)} ${lock.known && lock.locked ? t(KYC_LOCKED_REASON_KEY) : ""}`,
        kycExpiry || identityExpiry
          ? `${t("سارٍ حتى")} ${kycExpiry || identityExpiry}`
          : t("لا شارة هوية سارية لديك حاليًا فلا تاريخ انتهاء لها"),
        kycBadge || kycPending
          ? t("اسحب الموافقة من لوحة توثيق الهوية أدناه فيُحذف المستند وتُلغى الشارة")
          : t("لا مستند محفوظ لديك حاليًا فلا شيء لحذفه"))}
      {normTrust ? row("my-data-trust-level", t("درجة الموثوقية"),
        normTrust.score != null ? `${normTrust.score}/100` : "",
        meaningOf(`tier-${normTrust.tier}`),
        t("يتغير المستوى تلقائيًا مع إشاراتك، والبلاغات المفتوحة قد تخفضه؛ لا يُشترى ولا يُلغى يدويًا"),
        t("لا زر حذف للمستوى؛ إغلاق الحساب من طلب حذف الحساب ينهي ظهوره")) : null}
      {myBadges && myBadges.badges.length ? row("my-data-badges",
        t("شاراتي"), `${myBadges.score}/100`,
        myBadges.badges.map((b) => `${b.earned ? "✓" : "○"} ${b.label || b.key}`).join(" · "),
        "", "") : null}
      {row("my-data-privacy", t("الخصوصية"), "",
        `${t("يظهر للآخرين: اسمك ومدينتك وشاراتك ومستوى ثقتك، ورقم هاتفك فقط إذا أبقيت إظهاره مفعّلًا.")} ${t("يبقى خاصًا: بريدك ورقم مستندك وبيانات جلستك لا تظهر للمشترين.")}`,
        "",
        t("حذف الحساب وكل بياناته: من الإعدادات ← طلب حذف الحساب، ويُراجع الطلب قبل التنفيذ."))}
      <TouchableOpacity
        testID="my-data-privacy-link"
        accessibilityRole="button"
        accessibilityLabel={t("سياسة الخصوصية")}
        onPress={() => {
          try { navigation?.navigate?.("StaticPage", { slug: "privacy" }); } catch { /* no nav host */ }
        }}
        style={{ minHeight: 48, justifyContent: "center", marginTop: 8 }}>
        <Text style={{ color: colorOf(palette, "primaryText", safeGet(colors, "primary")), fontWeight: "900", fontSize: 13 }}>
          {t("سياسة الخصوصية")}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderRadius: (Number.isFinite(safeGet(radius, "lg")) && safeGet(radius, "lg") > 0 ? safeGet(radius, "lg") : 20), padding: 16, marginHorizontal: 16, marginBottom: 14, gap: 8 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { fontSize: 16, fontWeight: "700" },
  body: { fontSize: 12, lineHeight: 20, marginTop: 4 },
  bold: { fontWeight: "900" },
  row: { borderWidth: 1, borderRadius: 14, padding: 10 },
  rowTitle: { fontSize: 14, fontWeight: "700" },
  rowState: { fontSize: 12, fontWeight: "700" },
});
