// Trust hub (final sweep B): mobile mirror of web
// pages/TrustPage.js — blind double rating + delivery PIN,
// seriousness record + appeal, verification levels + licence
// declaration, seller offers, per-country transparency. No
// payments: the PIN receipts handover only.
import { useCallback, useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import { toLatinDigits } from "../latinDigits";
import { confirmWith } from "../bidGuard";
import {
    View, Text, ScrollView, TouchableOpacity, StyleSheet,
    ActivityIndicator, RefreshControl, TextInput,
} from "react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useAuth } from "../AuthContext";
import { useCountry } from "../CountryContext";
import { useI18n } from "../I18nContext";
import {
    LICENCE_TYPE_LABELS, SELLER_OFFER_STATUS_LABELS,
    SERIOUSNESS_EVENT_LABELS, SERIOUSNESS_LEVEL_LABELS,
    TRANSPARENCY_METRIC_LABELS, VERIFICATION_LEVEL_LABELS,
    VERIFICATION_STATUS_LABELS, VERIFICATION_TIER_LABELS, labelOf,
} from "../trustSweep";
import { useThemeMode } from "../ThemeContext";
import { Star } from "lucide-react-native";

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
const safeColors = { background: colors.surface, surface: colors.surface, surfaceElevated: colors.surfaceSunken,
  border: colors.border, text: colors.brandBlack, textMuted: colors.textMuted, primary: colors.success,
  primaryFg: colors.surface, accent: colors.warning, secondary: colors.brandBlack, danger: colors.danger,
  ...(colors && typeof colors === "object" ? colors : {}) };

const safeRadius = { lg: 16, md: 12, full: 999,
  ...(radius && typeof radius === "object" ? radius : {}) };
const labelTextOf = (map, key) => { // whitelist: unknown status/kind never rendered raw
  const k = textOf(key, 64); const m = recOf(map);
  return Object.prototype.hasOwnProperty.call(m, k) ? textOf(m[k], 200) : "";
};
const currencyOf = (v) => (/^[A-Z]{3}$/.test(textOf(v, 8)) ? textOf(v, 8) : "");

const TABS = [
    ["ratings", "التقييم الأعمى"], // i18n-data: t() key
    ["seriousness", "سجل الجدية"], // i18n-data: t() key
    ["verification", "مستويات التوثيق"], // i18n-data: t() key
    ["seller-offers", "عروض البائعين"], // i18n-data: t() key
    ["transparency", "شفافية الثقة"], // i18n-data: t() key
];

const COUNT_LABELS = {
    active_listings: "إعلانات نشطة", // i18n-data: t() key
    active_sellers: "بائعون نشطون", // i18n-data: t() key
    confirmed_deals: "صفقات مؤكدة من الطرفين", // i18n-data: t() key
    delivered_deals: "صفقات تم تسليمها", // i18n-data: t() key
    revealed_blind_ratings: "تقييمات أعمى ظهرت", // i18n-data: t() key
    auto_rejected_offers: "عروض رُفضت تلقائيًا دون الحد الأدنى", // i18n-data: t() key
    fresh_possession_badges: "شارات حيازة حديثة", // i18n-data: t() key
    closed_reports: "بلاغات أُغلقت", // i18n-data: t() key
};

export function TrustSweepScreen(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const safeProps = recOf(props);
    const navigation = recOf(safeProps.navigation);
    const route = recOf(safeProps.route);
    const t = tOf(recOf(useI18n()).t);
    const user = recOrNull(recOf(useAuth()).user);
    const country = recOrNull(recOf(useCountry()).current);
    const aliveRef = useRef(true);
    const busyRef = useRef("");
    const navRef = useRef(0);
    const refreshRef = useRef(false);
    useEffect(() => { aliveRef.current = true;
        return () => { aliveRef.current = false; }; }, []);
    const goLogin = () => { // double-tap nav guard + whitelist route
        const now = Date.now();
        if (now - navRef.current < 800) return;
        navRef.current = now;
        try { if (typeof navigation.navigate === "function") navigation.navigate("Login", { returnTo: "Trust" }); } catch {}
    };
    const [tab, setTab] = useState(
        TABS.some(([k]) => k === recOf(route.params).tab)
            ? route.params.tab : "ratings");
    // Deep link shaary://trust?tab=<key> must switch the tab even
    // when this screen is already mounted (useState initial value only
    // runs once). Horizontal chip strip is off-screen for later tabs.
    useEffect(() => {
        if (TABS.some(([k]) => k === recOf(route.params).tab)) setTab(route.params.tab);
    }, [recOf(route.params).tab]);
    const [data, setData] = useState(null);
    const [busyId, setBusyId] = useState("");
    const [refreshing, setRefreshing] = useState(false);
    const [mintedPins, setMintedPins] = useState({});
    const [pinInputs, setPinInputs] = useState({});
    const [stars, setStars] = useState({});
    const [comments, setComments] = useState({});
    const [appealReasons, setAppealReasons] = useState({});
    const [licType, setLicType] = useState("commercial");
    const [licNumber, setLicNumber] = useState("");
    const [licExpiry, setLicExpiry] = useState("");
    const seqRef = useRef(0);

    const load = useCallback(() => {
        const seq = ++seqRef.current;
        setData(null);
        const countryCode = /^[A-Z]{2}$/.test(country && country.code || "") ? country.code : null;
        const jobs = {
            ratings: () => Promise.all([
                api.get("/deal-confirmations/mine"),
                api.get("/deal-ratings/mine"),
            ]).then(([deals, ratings]) => ({
                deals: rowsOf(recOf(recOf(deals).data).items),
                ratings: recOf(recOf(ratings).data),
            })),
            seriousness: () => api.get("/users/me/seriousness")
                .then((r) => recOf(recOf(r).data)),
            verification: () => api.get("/users/me/verification")
                .then((r) => recOf(recOf(r).data)),
            "seller-offers": () => api.get("/seller-offers/mine")
                .then((r) => recOf(recOf(r).data)),
            transparency: () => api.get("/trust/transparency", {
                params: countryCode ? { country_code: countryCode } : {},
            }).then((r) => recOf(recOf(r).data)),
        };
        if (!user && tab !== "transparency") {
            setData({});
            return Promise.resolve();
        }
        const job = jobs[tab];
        if (typeof job !== "function") { setData({}); return Promise.resolve(); }
        return job().then((value) => { // alive/sequence race guard
            if (aliveRef.current && seqRef.current === seq) setData(recOf(value));
        }).catch(() => {
            if (aliveRef.current && seqRef.current === seq) setData({});
        });
    }, [user, tab, country && country.code]);

    useEffect(() => { load(); }, [load]);

    const act = async (id, run, doneLabel) => {
        const safeId = idOf(id);
        if (!safeId || typeof run !== "function") return null; // missing-id: no action
        if (busyRef.current) return null; // double-tap act guard
        busyRef.current = safeId;
        setBusyId(safeId);
        try {
            const result = await run();
            if (!aliveRef.current) return result;
            if (doneLabel) showFeedback(t(textOf(doneLabel, 200)));
            await load();
            return result;
        } catch (e) {
            if (aliveRef.current) showFeedback(errorTextOf(e, t("تعذر التحديث")));
            return null;
        } finally { busyRef.current = ""; if (aliveRef.current) setBusyId(""); }
    };

    const card = (key, children) => (
        <View key={key} style={s.card} testID={key === "login" ? "trust-guest" : undefined}>{children}</View>
    );

    let body = null;
    if (data === null) {
        body = <ActivityIndicator color={palette.primary}
            style={{ marginTop: 32 }} />;
    } else if (!user && tab !== "transparency") {
        body = card("login", (
            <TouchableOpacity accessibilityRole="button" style={s.primaryBtn} testID="trust-guest-login-btn"
                onPress={goLogin}>
                <Text style={s.primaryBtnText}>
                    {t("سجّل الدخول لعرض مركز الثقة")}</Text>
            </TouchableOpacity>
        ));
    } else if (tab === "ratings") {
        const deals = rowsOf(data.deals)
            .filter((d) => d.status === "confirmed" && idOf(d.id));
        const ratings = recOf(data.ratings);
        body = (
            <View>
                <Text style={s.intro}>
                    {t("بعد تأكيد الصفقة من الطرفين: سلّم برمز التسليم، ثم قيّم تقييمًا أعمى لا يظهر حتى يقيّم الطرفان أو تنتهي المهلة. لا نحتجز أي مبلغ — الرمز إثبات تسليم فقط.")}
                </Text>
                {deals.length === 0 && (
                    <Text style={s.empty}>
                        {t("لا صفقات مؤكدة بعد. أكّد سعر البيع من صفحة الإعلان أولًا.")}</Text>
                )}
                {deals.map((deal) => card(idOf(deal.id), (
                    <View>
                        <Text style={s.title}>
                            {textOf(deal.listing_title, 160) || idOf(deal.listing_id)}</Text>
                        <Text style={s.body}>
                            {t("السعر المؤكد")}:{" "}
                            {moneyTextOf(deal.final_price)}
                            {" "}{currencyOf(deal.currency_code)}
                        </Text>
                        {deal.delivery?.state === "delivered" ? (
                            <Text style={s.body}>
                                {t("تم التسليم — باب التقييم الأعمى مفتوح")}
                                {dateTextOf(deal.delivery.blind_rating_closes_at)
                                    ? ` · ${t("يُغلق")}: ${dateTextOf(deal.delivery.blind_rating_closes_at)}`
                                    : ""}
                            </Text>
                        ) : (
                            <View>
                                {!!textOf(mintedPins[deal.id], 12) && (
                                    <Text style={s.pin} accessibilityLiveRegion="polite">
                                        {textOf(mintedPins[deal.id], 12)}</Text>
                                )}
                                <Text style={s.body}>
                                    {t("أعطِ الرمز للطرف الآخر عند التسليم الفعلي فقط، ويدخله هو لإثبات الاستلام.")}
                                </Text>
                                <TouchableOpacity accessibilityRole="button" style={s.actionBtn}
                                    disabled={busyId === deal.id}
                                    onPress={() => act(deal.id,
                                        async () => {
                                            const minted = recOf(recOf(await api.post(
                                                `/deal-confirmations/${encId(deal.id)}/delivery-pin`, {})).data);
                                            const pin = textOf(minted.pin, 12);
                                            if (pin && aliveRef.current) setMintedPins((p) => ({
                                                ...recOf(p),
                                                [idOf(deal.id)]: pin,
                                            }));
                                        })}>
                                    <Text style={s.actionText}>
                                        {t("إنشاء رمز التسليم")}</Text>
                                </TouchableOpacity>
                                <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={t("إدخال")}
                                    value={textOf(pinInputs[deal.id], 12)}
                                    maxLength={12}
                                    onChangeText={(v) => setPinInputs(
                                        (p) => ({ ...recOf(p), [idOf(deal.id)]: toLatinDigits(textOf(v, 12)).replace(/[^0-9]/g, "") }))}
                                    placeholder={t("رمز التسليم الذي استلمته")}
                                    keyboardType="numeric"
                                    style={s.input} />
                                <TouchableOpacity accessibilityRole="button" style={s.actionBtn}
                                    disabled={busyId === deal.id}
                                    onPress={() => act(deal.id, () =>
                                        api.post(
                                            `/deal-confirmations/${encId(deal.id)}/delivery-confirm`,
                                            { pin: toLatinDigits(textOf(pinInputs[deal.id], 12)).replace(/[^0-9]/g, "") }),
                                        "تم إثبات التسليم — باب التقييم الأعمى مفتوح")}>
                                    <Text style={s.actionText}>
                                        {t("تأكيد الاستلام بالرمز")}</Text>
                                </TouchableOpacity>
                            </View>
                        )}
                    </View>
                )))}
                {rowsOf(ratings.awaiting_my_rating, "deal_id").filter((item) => idOf(item.deal_id)).map((item) =>
                    card(`await-${idOf(item.deal_id)}`, (
                        <View>
                            <Text style={s.title}>
                                {textOf(item.listing_title, 160)}</Text>
                            <Text style={s.body}>
                                {t("تقييمك مخفي ولا يراه الطرف الآخر حتى يقيّم هو أيضًا أو تنتهي المهلة، ويمكنك تعديله أو حذفه ما دام تقييمك.")}
                            </Text>
                            <View style={s.chipsRow}>
                                {[1, 2, 3, 4, 5].map((value) => (
                                    <TouchableOpacity accessibilityRole="button" key={value}
                                        accessibilityState={{ selected: stars[item.deal_id] === value }}
                                        accessibilityLabel={t("تقييم بالنجوم")}
                                        onPress={() => setStars((p) => ({
                                            ...recOf(p),
                                            [idOf(item.deal_id)]: clampOf(value, 1, 5),
                                        }))}
                                        style={[s.chip,
                                            stars[item.deal_id] === value
                                                && s.chipActive]}>
                                        <Text style={[s.chipText,
                                            stars[item.deal_id] === value
                                                && s.chipTextActive]}>
                                            {value}{" "}<Star size={16} color={palette.warning} fill={palette.warning} /></Text>
                                    </TouchableOpacity>
                                ))}
                            </View>
                            <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={t("إدخال")}
                                value={textOf(comments[item.deal_id], 500)}
                                maxLength={500}
                                placeholder={t("تعليق (اختياري — دون بيانات تواصل)")}
                                onChangeText={(v) => setComments(
                                    (p) => ({
                                        ...recOf(p), [idOf(item.deal_id)]: textOf(v, 500) }))}
                                style={s.input} />
                            <TouchableOpacity accessibilityRole="button" style={s.primaryBtn}
                                disabled={busyId === item.deal_id
                                    || !stars[item.deal_id]}
                                onPress={() => act(item.deal_id, () =>
                                    api.post(
                                        `/deal-confirmations/${encId(item.deal_id)}/blind-rating`,
                                        {
                                            stars: Math.round(clampOf(stars[item.deal_id], 1, 5)),
                                            comment:
                                                textOf(comments[item.deal_id], 500),
                                        }),
                                    "أُرسل تقييمك مخفيًا")}>
                                <Text style={s.primaryBtnText}>
                                    {t("إرسال التقييم الأعمى")}</Text>
                            </TouchableOpacity>
                        </View>
                    )))}
                {rowsOf(ratings.items)
                    .map((rating) => card(idOf(rating.id) || textOf(rating.listing_title, 40), (
                        <View>
                            <Text style={s.title}>
                                {textOf(rating.listing_title, 160)}</Text>
                            <Text style={s.body}>
                                {rating.mine === true || rating.status === "revealed"
                                    ? `${Math.round(clampOf(rating.stars, 0, 5))}/5 · ${textOf(rating.comment, 500)}`
                                    : t("تقييم مخفي — يظهر عند تقييم الطرفين أو انتهاء المهلة")}
                            </Text>
                            {dateTextOf(rating.created_at) ? (
                                <Text style={s.body}>
                                    {dateTextOf(rating.created_at)}
                                    {rating.edited === true ? ` · ${t("معدّل")}` : ""}
                                </Text>
                            ) : null}
                            {rating.mine === true && idOf(rating.id) ? (
                                <View>
                                    <View style={s.chipsRow}>
                                        {[1, 2, 3, 4, 5].map((value) => (
                                            <TouchableOpacity accessibilityRole="button" key={value}
                                                accessibilityLabel={t("تعديل التقييم")}
                                                disabled={busyId === rating.id}
                                                onPress={() => act(rating.id, () =>
                                                    api.patch(`/deal-ratings/${encId(rating.id)}`, {
                                                        stars: value,
                                                        comment: textOf(rating.comment, 500),
                                                    }), t("عُدّل تقييمك"))}
                                                style={[s.chip,
                                                    Math.round(clampOf(rating.stars, 0, 5)) === value
                                                        && s.chipActive]}>
                                                <Text style={[s.chipText,
                                                    Math.round(clampOf(rating.stars, 0, 5)) === value
                                                        && s.chipTextActive]}>
                                                    {value}{" "}<Star size={16} color={palette.warning} fill={palette.warning} /></Text>
                                            </TouchableOpacity>
                                        ))}
                                    </View>
                                    <TouchableOpacity accessibilityRole="button" style={s.primaryBtn}
                                        disabled={busyId === rating.id}
                                        onPress={() => act(rating.id, () =>
                                            api.delete(`/deal-ratings/${encId(rating.id)}`),
                                            t("حُذف تقييمك"))}>
                                        <Text style={s.primaryBtnText}>
                                            {t("حذف تقييمي")}</Text>
                                    </TouchableOpacity>
                                </View>
                            ) : null}
                        </View>
                    )))}
            </View>
        );
    } else if (tab === "seriousness") {
        const summary = data || {};
        body = (
            <View>
                <Text style={s.intro}>
                    {t("سجل جديتك من نتائج موثقة: صفقات مؤكدة، معاينات، حجوزات، عروض مقبولة وغيابات. لا درجة قبل ثلاث نتائج على الأقل.")}
                </Text>
                {card("summary", (
                    <View>
                        <Text style={s.title}>
                            {summary.available === true
                                ? `${pctOf(summary.score)}/100 · ${t(labelTextOf(SERIOUSNESS_LEVEL_LABELS, summary.level))}`
                                : t("بيانات غير كافية بعد لدرجة جدية")}
                        </Text>
                        <Text style={s.body}>
                            {t("نتائج إيجابية")}:{" "}
                            {countOf(summary.positive_events)}
                            {" · "}{t("نتائج سلبية")}:{" "}
                            {countOf(summary.negative_events)}
                        </Text>
                    </View>
                ))}
                {rowsOf(data.events, "key").filter((event) => idOf(event.key)).map((event) => card(
                    idOf(event.key), (
                        <View>
                            <Text style={s.title}>
                                {t(labelTextOf(SERIOUSNESS_EVENT_LABELS,
                                    event.kind))}
                                {" "}({finiteOf(event.weight) > 0 ? "+" : ""}
                                {Math.round(clampOf(event.weight, -100, 100))})
                            </Text>
                            <Text style={s.body}>
                                {dateTextOf(event.at)}
                                {event.excluded_by_appeal
                                    ? ` · ${t("مستبعد باعتراض مقبول")}` : ""}
                                {event.appeal_status === "pending"
                                    ? ` · ${t("اعتراض قيد المراجعة")}` : ""}
                            </Text>
                            {finiteOf(event.weight) < 0
                                && !event.excluded_by_appeal
                                && event.appeal_status !== "pending" && (
                                <View>
                                    <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={t("إدخال")}
                                        value={textOf(appealReasons[
                                            event.key], 1000)}
                                        maxLength={1000}
                                        placeholder={t("سبب الاعتراض — اشرح ما حدث")}
                                        onChangeText={(v) =>
                                            setAppealReasons((p) => ({
                                                ...recOf(p),
                                                [idOf(event.key)]: textOf(v, 1000),
                                            }))}
                                        style={s.input} />
                                    <TouchableOpacity accessibilityRole="button" style={s.actionBtn}
                                        onPress={() => act(
                                            event.key, () =>
                                                api.post(
                                                    "/users/me/seriousness/appeals",
                                                    {
                                                        event_key:
                                                            idOf(event.key),
                                                        reason:
                                                            textOf(appealReasons[event.key], 1000),
                                                    }),
                                            "وصل اعتراضك وسيُراجع")}>
                                        <Text style={s.actionText}>
                                            {t("اعتراض على هذه النتيجة")}</Text>
                                    </TouchableOpacity>
                                </View>
                            )}
                        </View>
                    )))}
            </View>
        );
    } else if (tab === "verification") {
        const verification = data || {};
        body = (
            <View>
                <Text style={s.intro}>
                    {t("المُعلَن ليس مُوثّقًا: ما تعلنه بنفسك يبقى «مُعلَنًا» حتى تتحقق الإدارة منه لدى الجهة المختصة.")}
                </Text>
                {card("levels", (
                    <View>
                        <Text style={s.title}>
                            {t("مستواك الحالي")}:{" "}
                            {t(labelTextOf(VERIFICATION_TIER_LABELS,
                                verification.tier))}
                        </Text>
                        {rowsOf(verification.levels, "key").map((level) => (
                            <Text key={idOf(level.key) || textOf(level.status, 40)} style={s.body}>
                                {t(labelTextOf(VERIFICATION_LEVEL_LABELS,
                                    level.key))}
                                {": "}
                                {t(labelTextOf(VERIFICATION_STATUS_LABELS,
                                    level.status))}
                                {textOf(level.number_masked, 32)
                                    ? ` ${textOf(level.number_masked, 32)}` : ""}
                                {dateTextOf(level.expires_at)
                                    ? ` · ${t("ينتهي")}: ${dateTextOf(level.expires_at)}`
                                    : ""}
                            </Text>
                        ))}
                    </View>
                ))}
                {card("licence", (
                    <View>
                        <Text style={s.title}>
                            {t("إعلان رخصة مهنية")}</Text>
                        <Text style={s.body}>
                            {t("يُحفظ الرقم مقنّعًا، ويبقى «مُعلَنًا» حتى تتحقق الإدارة. إعلان جديد يلغي أي توثيق سابق.")}
                        </Text>
                        <View style={s.chipsRow}>
                            {Object.entries(recOf(LICENCE_TYPE_LABELS))
                                .map(([value, label]) => (
                                    <TouchableOpacity accessibilityRole="button" key={value}
                                        onPress={() => setLicType(textOf(value, 64))}
                                        style={[s.chip,
                                            licType === value
                                                && s.chipActive]}
                                        accessibilityState={{ selected: licType === value }}>
                                        <Text style={[s.chipText,
                                            licType === value
                                                && s.chipTextActive]}>
                                            {t(label)}</Text>
                                    </TouchableOpacity>
                                ))}
                        </View>
                        <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={t("إدخال")} value={textOf(licNumber, 64)} maxLength={64}
                            onChangeText={(v) => setLicNumber(textOf(v, 64))}
                            placeholder={t("رقم الرخصة")}
                            style={s.input} />
                        <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={t("إدخال")} value={textOf(licExpiry, 10)} maxLength={10}
                            onChangeText={(v) => setLicExpiry(textOf(v, 10).replace(/[^0-9-]/g, ""))}
                            placeholder={t("تاريخ انتهاء الرخصة (اختياري) YYYY-MM-DD")}
                            autoCapitalize="none" style={s.input} />
                        <TouchableOpacity accessibilityRole="button" style={s.primaryBtn}
                            disabled={busyId === "licence"}
                            onPress={() => {
                                const exp = textOf(licExpiry, 10).trim();
                                const validExp = !exp || (/^\d{4}-\d{2}-\d{2}$/.test(exp) && dateTextOf(exp));
                                if (!validExp || !Object.prototype.hasOwnProperty.call(recOf(LICENCE_TYPE_LABELS), licType)
                                    || !textOf(licNumber, 64).trim()) { showFeedback(t("تعذر التحديث")); return; }
                                act("licence", () =>
                                api.post("/users/me/licence-declaration",
                                    {
                                        licence_type: licType,
                                        licence_number: textOf(licNumber, 64).trim(),
                                        expires_at: exp || null,
                                    }),
                                t("حُفظ إعلان الرخصة مقنّعًا — بانتظار تحقق الإدارة")); }}>
                            <Text style={s.primaryBtnText}>
                                {t("حفظ إعلان الرخصة")}</Text>
                        </TouchableOpacity>
                    </View>
                ))}
            </View>
        );
    } else if (tab === "seller-offers") {
        const items = rowsOf(data.items).filter((o) => idOf(o.id));
        body = (
            <View>
                <Text style={s.intro}>
                    {t("عروض خاصة من بائعين أبديت اهتمامًا بإعلاناتهم. القبول اتفاق على السعر، والدفع خارج المنصة.")}
                </Text>
                {items.length === 0 && (
                    <Text style={s.empty}>
                        {t("لا عروض بائعين بعد.")}</Text>
                )}
                {items.map((offer) => card(idOf(offer.id), (
                    <View>
                        <Text style={s.title}>
                            {textOf(offer.listing_title, 160)}</Text>
                        <Text style={s.body}>
                            {moneyTextOf(offer.asking_price)}
                            {" ← "}
                            {moneyTextOf(offer.amount)}
                            {" "}{currencyOf(offer.currency_code)}
                            {" · "}
                            {t(labelTextOf(SELLER_OFFER_STATUS_LABELS,
                                offer.status))}
                            {dateTextOf(offer.expires_at)
                                ? ` · ${t("ينتهي")}: ${dateTextOf(offer.expires_at)}`
                                : ""}
                        </Text>
                        {!!textOf(offer.message, 500) && (
                            <Text style={s.body}>{textOf(offer.message, 500)}</Text>
                        )}
                        {offer.status === "pending" && (
                            <View style={s.chipsRow}>
                                {offer.role === "buyer" && (
                                    <>
                                        <TouchableOpacity accessibilityRole="button"
                                            style={s.actionBtn}
                                            onPress={async () => {
                                                // P4: confirm before accepting.
                                                const summaryText = `${textOf(offer.listing_title, 160)}\n`
                                                    + `${moneyTextOf(offer.amount)} ${currencyOf(offer.currency_code)}\n`
                                                    + `${t("سيُحجز الإعلان مؤقتًا وتُفتح محادثة مع الطرف الآخر — الدفع خارج المنصة")}`;
                                                if (!await confirmWith(showFeedback, t, t("قبول هذا العرض؟"), summaryText, t("قبول العرض"))) return;
                                                act(offer.id,
                                                    () => api.post(
                                                        `/seller-offers/${encId(offer.id)}/respond`,
                                                        { action: "accept" }),
                                                    "قُبل العرض — الدفع خارج المنصة");
                                            }}>
                                            <Text style={s.actionText}>
                                                {t("قبول العرض")}</Text>
                                        </TouchableOpacity>
                                        <TouchableOpacity accessibilityRole="button"
                                            style={s.actionBtn}
                                            onPress={() => act(offer.id,
                                                () => api.post(
                                                    `/seller-offers/${encId(offer.id)}/respond`,
                                                    { action: "reject" }),
                                                "رُفض العرض")}>
                                            <Text style={s.actionText}>
                                                {t("رفض")}</Text>
                                        </TouchableOpacity>
                                    </>
                                )}
                                {offer.role === "seller" && (
                                    <TouchableOpacity accessibilityRole="button" style={s.actionBtn}
                                        onPress={() => act(offer.id,
                                            () => api.post(
                                                `/seller-offers/${encId(offer.id)}/respond`,
                                                { action: "cancel" }),
                                            "أُلغي العرض")}>
                                        <Text style={s.actionText}>
                                            {t("إلغاء العرض")}</Text>
                                    </TouchableOpacity>
                                )}
                            </View>
                        )}
                    </View>
                )))}
            </View>
        );
    } else {
        const counts = recOf(data.counts);
        const metrics = rowsOf(data.metrics, "key").filter((m) => idOf(m.key));
        body = (
            <View>
                <Text style={s.intro}>
                    {t("أرقام حقيقية من نتائج موثقة في دولتك فقط خلال آخر ٩٠ يومًا. النسب الصغيرة العينة لا تظهر حتى لا تُقرأ خطأً. الدفع بين الطرفين خارج المنصة.")}
                </Text>
                {card("counts", (
                    <View>
                        <Text style={s.title}>
                            {t("أعداد موثقة")}</Text>
                        {Object.entries(COUNT_LABELS)
                            .map(([key, label]) => (
                                <Text key={key} style={s.body}>
                                    {t(label)}:{" "}
                                    {countOf(counts[key])
                                        .toLocaleString()}
                                </Text>
                            ))}
                    </View>
                ))}
                {card("metrics", (
                    <View>
                        <Text style={s.title}>
                            {t("مؤشرات الثقة")}</Text>
                        {metrics
                            .map((metric) => (
                                <Text key={idOf(metric.key)} style={s.body}>
                                    {t(labelTextOf(
                                        TRANSPARENCY_METRIC_LABELS,
                                        metric.key))}
                                    {": "}
                                    {metric.available === true
                                        ? (textOf(metric.key, 64).endsWith("_rate")
                                            || textOf(metric.key, 64)
                                                .endsWith("_share")
                                            ? `${pctOf(finiteOf(metric.value) * 100)}\u066A`
                                            : clampOf(metric.value, 0, 1000000)
                                                .toFixed(1))
                                        : `${t("بيانات غير كافية بعد")} (${t("يلزم")} ${countOf(metric.gate_min_sample)})`}
                                </Text>
                            ))}
                    </View>
                ))}
            </View>
        );
    }

    return (
        <ScrollView testID="trust-sweep-screen" style={s.root}
            contentContainerStyle={s.content}
            refreshControl={<RefreshControl refreshing={refreshing}
                onRefresh={async () => { // double-tap refresh guard
                    if (refreshRef.current) return;
                    refreshRef.current = true;
                    setRefreshing(true);
                    try { await load(); } finally {
                        refreshRef.current = false;
                        if (aliveRef.current) setRefreshing(false);
                    }
                }} />}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}
                contentContainerStyle={s.chipsRow}>
                {TABS.map(([key, label]) => (
                    <TouchableOpacity accessibilityRole="button" key={key} testID={`trust-tab-${key}`}
                        accessibilityState={{ selected: tab === key }}
                        accessibilityLabel={t(label)}
                        onPress={() => setTab(key)}
                        style={[s.chip, tab === key && s.chipActive]}>
                        <Text style={[s.chipText,
                            tab === key && s.chipTextActive]}>
                            {t(label)}</Text>
                    </TouchableOpacity>
                ))}
            </ScrollView>
            {body}
        </ScrollView>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    root: { flex: 1, backgroundColor: palette.bg },
    content: { padding: 16, paddingBottom: 40 },
    intro: {
        fontSize: 14, color: palette.textMuted, marginTop: 8,
        lineHeight: 20,
    },
    empty: {
        fontSize: 14, color: palette.textMuted, marginTop: 24,
        textAlign: "center",
    },
    card: {
        backgroundColor: palette.surface, borderWidth: 1,
        borderColor: palette.border, borderRadius: safeRadius.lg,
        padding: 14, marginTop: 12,
    },
    title: { fontSize: 16, fontWeight: "700", color: palette.text },
    body: {
        fontSize: 14, color: palette.textMuted, marginTop: 4,
        lineHeight: 19,
    },
    pin: {
        fontSize: 32, fontWeight: "900", color: palette.text,
        textAlign: "center", letterSpacing: 8, marginVertical: 10,
    },
    input: {
        backgroundColor: palette.surfaceElevated, borderWidth: 1,
        borderColor: palette.border, borderRadius: safeRadius.md,
        paddingHorizontal: 12, paddingVertical: 10,
        color: palette.text, marginTop: 8,
    },
    actionBtn: {
        alignItems: "center", justifyContent: "center",
        backgroundColor: palette.surfaceElevated,
        borderRadius: safeRadius.md, paddingVertical: 12,
        paddingHorizontal: 16, marginTop: 8, minHeight: 48,
    },
    actionText: {
        fontSize: 14, fontWeight: "700", color: palette.text,
    },
    primaryBtn: {
        backgroundColor: palette.primary, borderRadius: safeRadius.md,
        paddingVertical: 13, alignItems: "center", marginTop: 12,
        minHeight: 48,
    },
    primaryBtnText: {
        color: palette.primaryFg, fontSize: 16, fontWeight: "700",
    },
    chipsRow: {
        flexDirection: "row", flexWrap: "wrap", gap: 8,
        paddingVertical: 8,
    },
    chip: {
        borderWidth: 1, borderColor: palette.border,
        borderRadius: safeRadius.full, paddingHorizontal: 12,
        paddingVertical: 8, minHeight: 48, justifyContent: "center",
    },
    chipActive: {
        backgroundColor: palette.primary,
        borderColor: palette.primary,
    },
    chipText: { fontSize: 14, fontWeight: "700", color: palette.text },
    chipTextActive: { color: palette.primaryFg },
});
