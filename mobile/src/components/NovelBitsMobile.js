// Novel features (mobile): coin-stake meetup commitment,
// price-drop label + owner schedule panel, wanted-ads matches.
// Mirrors web components/NovelBits.js; coins are
// earned-only and a burned stake goes to the community pool,
// never to the counterparty.
import { useCallback, useEffect, useState } from "react";
import {
    View, Text, TextInput, TouchableOpacity, StyleSheet, Alert,
} from "react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
// --- watch-0512 hardening helpers (correct-data behaviour preserved) ---
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const arrOf = (v) => (Array.isArray(v) ? v : []);
const textOf = (v, cap = 200) => (typeof v === "string" || typeof v === "number"
  ? String(v).replace(/[\u0000-\u001F\u007F]/g, " ").slice(0, cap) : "");
const finiteOf = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const clampOf = (v, lo, hi) => Math.min(hi, Math.max(lo, finiteOf(v, lo)));
const countOf = (v) => Math.round(clampOf(v, 0, 1000000000));
const pctOf = (v) => Math.round(clampOf(v, 0, 100));
const moneyOf = (v) => { const n = Number(String(v ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 1000000000000) : null; };
const idOf = (v) => { const s = textOf(v, 128).trim(); return s && !/[\s/\\?#]/.test(s) ? s : ""; };
const encId = (v) => encodeURIComponent(idOf(v));
const langOf = (v) => (["ar","en","fr","tr","hi","ur","bn","auto"].includes(v) ? v : "ar"); // language whitelist
const dateTextOf = (v) => { // invalid date: no display
  if (!v) return ""; const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
};
const dateTimeTextOf = (v) => { // invalid date: no display
  if (!v) return ""; const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
};
const rowsOf = (v, key = "id") => { // non-array/null-row/duplicate/missing-id sanitization
  const seen = new Set(); const out = [];
  for (const row of arrOf(v)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const k = idOf(row[key]);
    if (!k || seen.has(k)) continue; seen.add(k);
    out.push(row); if (out.length >= 500) break;
  }
  return out;
};
const stringsOf = (v, cap = 128) => { // deduped capped string list
  const seen = new Set(); const out = [];
  for (const x of arrOf(v)) { const s = textOf(x, cap).trim();
    if (s && !seen.has(s)) { seen.add(s); out.push(s); } if (out.length >= 100) break; }
  return out;
};
const tOf = (fn) => (typeof fn === "function"
  ? (s) => { try { const r = fn(s); return typeof r === "string" ? r : textOf(s, 500); } catch { return textOf(s, 500); } }
  : (s) => textOf(s, 500));
const fnOf = (fn) => (typeof fn === "function" ? fn : () => {});
const knownLabelOf = (map, key, fallback = "") => // whitelist: unknown never rendered raw
  (Object.prototype.hasOwnProperty.call(recOf(map), key) ? textOf(map[key], 200) : fallback);
const paletteOf = (p) => ({ bg: "#FFFFFF", background: "#FFFFFF", surface: "#FFFFFF",
  surfaceCard: "#FFFFFF", surfaceElevated: "#F3F4F6", border: "#E5E7EB",
  text: "#111827", textMuted: "#6B7280", primary: "#0F766E", primaryHover: "#0F766E",
  primaryFg: "#FFFFFF", accent: "#F59E0B", secondary: "#111827", danger: "#DC2626",
  success: "#059669", ...recOf(p) });
const insetsOf = (v) => { const r = recOf(v); return {
  top: clampOf(r.top, 0, 200), bottom: clampOf(r.bottom, 0, 200),
  left: clampOf(r.left, 0, 200), right: clampOf(r.right, 0, 200) }; };
const safeParse = (v, fallback) => { // corrupt storage: fallback, never throw
  try { const r = JSON.parse(textOf(v, 2000000) || "null"); return r ?? fallback; }
  catch { return fallback; }
};
const detailOf = (e) => textOf(recOf(recOf(recOf(e).response).data).detail, 500); // safe error, no raw e.response
const detailRecOf = (e) => recOf(recOf(recOf(recOf(e).response).data).detail);
const statusOf = (e) => countOf(recOf(recOf(e).response).status);
const urlOf = (v) => { // scheme whitelist: unknown never opened raw
  const u = textOf(v, 2048).trim();
  return /^(https?:\/\/|tel:|mailto:)/i.test(u) ? u : "";
};
const safeOpen = (linking, v) => {
  const u = urlOf(v); if (!u) return Promise.resolve(false);
  try { return Promise.resolve(linking?.openURL?.(u)).then(() => true).catch(() => false); }
  catch { return Promise.resolve(false); }
};
// double-tap guard: same action key inside the window is dropped
const lastTapAt = new Map();
const tapGuard = (key, ms = 600) => {
  const now = Date.now();
  if (now - (lastTapAt.get(key) || 0) < ms) return false;
  lastTapAt.set(key, now); return true;
};
let lastNavAt = 0; let lastNavKey = "";
const goNav = (navigation, route, params) => { // route whitelist + double-tap nav guard
  if (!NAV_ROUTES.includes(route)) return;
  const now = Date.now(); const k = route + JSON.stringify(recOf(params));
  if (k === lastNavKey && now - lastNavAt < 600) return;
  lastNavKey = k; lastNavAt = now;
  try { goNav(navigation, route, params); } catch {}
};

const NAV_ROUTES = ["ListingDetail"];
const safeColors = { bg: "#FFFFFF", background: "#FFFFFF", surface: "#FFFFFF",
  surfaceCard: "#FFFFFF", surfaceElevated: "#F3F4F6", border: "#E5E7EB",
  text: "#111827", textMuted: "#6B7280", primary: "#0F766E", primaryDeep: "#0F766E",
  primaryHover: "#0F766E", primaryFg: "#FFFFFF", accent: "#F59E0B",
  secondary: "#111827", danger: "#DC2626", success: "#059669",
  ...recOf(colors) };
const safeRadius = { sm: 6, md: 10, lg: 14, xl: 20, full: 999, ...recOf(radius) };


export function StakePanelMobile({ viewing, onChanged }) {
    const t = tOf(recOf(useI18n()).t);
    const [busy, setBusy] = useState(false);
    const [myCode, setMyCode] = useState("");
    const [otherCode, setOtherCode] = useState("");
    const [disputeReason, setDisputeReason] = useState("");
    const viewingRec = recOf(viewing);
    const stake = recOf(viewingRec.stake);
    const hasStake = !!viewingRec.stake;
    const mine = recOf(stake.mine); const theirs = recOf(stake.theirs);
    const stakeStatus = (v) => knownLabelOf({
        staked: t("محجوز"), pending_burn: t("بانتظار الحرق"),
        burned: t("محروق"), refunded: t("مسترد"),
        checked_in: t("تم الحضور"), released: t("مُفرج عنه"),
    }, v, t("حالة الرهان")); // unknown status never rendered raw
    if (viewingRec.status !== "accepted" && !hasStake) return null;
    const proposedAt = new Date(viewingRec.proposed_at).getTime();
    const past = Number.isFinite(proposedAt) && proposedAt <= Date.now(); // invalid date: not past
    const act = async (path, body, successKey) => {
        if (busy || !tapGuard("novel-stake-act")) return; // double-tap guard
        if (!/^\/viewings\/[A-Za-z0-9_-]+\/(stake|check-in)/.test(textOf(path, 256))) return; // path whitelist
        setBusy(true);
        try {
            const { data } = await api.post(path, recOf(body));
            const code = textOf(recOf(recOf(data).stake).my_checkin_code
                || recOf(data).my_checkin_code, 32);
            if (code) setMyCode(code);
            Alert.alert(t(successKey));
            try { fnOf(onChanged)(); } catch {}
        } catch (e) {
            Alert.alert(formatApiError(e) || t("تعذر تنفيذ الإجراء"));
        } finally { setBusy(false); }
    };
    return (
        <View testID={`stake-${viewingRec.id}`} style={s.box}>
            <Text style={s.title}>{t("رهان الجدية بالـCoins")}</Text>
            <Text style={s.hint}>
                {t("احجز Coins مكتسبة لتأكيد حضورك؛ تُسترد كاملة عند تسجيل الحضور، وتُحرق لصالح صندوق المجتمع عند عدم الحضور بعد فترة السماح، مع مهلة اعتراض. لا تذهب أبدًا للطرف الآخر.")}
            </Text>
            {hasStake && (
                <Text style={s.body}>
                    {t("رهانك")}: {mine.staked
                        ? `${countOf(mine.amount)} Coins · ${stakeStatus(mine.status)}`
                        : t("لا رهان")}
                    {" · "}{t("رهان الطرف الآخر")}: {theirs.staked
                        ? `${countOf(theirs.amount)} Coins · ${stakeStatus(theirs.status)}`
                        : t("لا رهان")}
                    {stake.dispute_until && mine.status === "pending_burn"
                        && dateTimeTextOf(stake.dispute_until)
                        ? ` · ${t("الاعتراض حتى")} ${dateTimeTextOf(stake.dispute_until)}`
                        : ""}
                </Text>
            )}
            {mine.status === "pending_burn" && (
                <View style={s.row}>
                    <TextInput value={disputeReason}
                        onChangeText={(v) => setDisputeReason(textOf(v, 2000))}
                        accessibilityLabel={t("سبب الاعتراض على حرق رهان الجدية")}
                        placeholder={t("سبب الاعتراض على حرق رهان الجدية")}
                        placeholderTextColor={safeColors.textMuted}
                        style={s.input} maxLength={2000} />
                    <TouchableOpacity disabled={busy || !disputeReason.trim()}
                        testID={`stake-dispute-${viewingRec.id}`}
                        style={s.btn}
                        onPress={() => act(`/viewings/${encId(viewingRec.id)}/stake/dispute`,
                            { reason: textOf(disputeReason, 500).trim() },
                            "تم إرسال الاعتراض")} accessibilityRole="button"> // i18n-data: t() key
                        <Text style={s.btnText}>{t("اعترض على الحرق")}</Text>
                    </TouchableOpacity>
                </View>
            )}
            {!!myCode && (
                <Text style={s.title}>
                    {t("رمز حضورك")}: {myCode}
                </Text>
            )}
            <View style={s.row}>
                {!past && viewingRec.status === "accepted"
                    && !mine.staked
                    && arrOf(stake.tiers).concat([5, 10, 20])
                        .filter((tier, i, all) => [5, 10, 20].includes(tier)
                            && all.indexOf(tier) === i
                            && (!hasStake || tier === stake.tier))
                        .map((tier) => (
                            <TouchableOpacity key={tier} disabled={busy}
                                testID={`stake-place-${viewingRec.id}-${tier}`}
                                style={[s.btn, s.btnPrimary]}
                                onPress={() => act(`/viewings/${encId(viewingRec.id)}/stake`, { tier },
                                    "تم حجز رهان الجدية")} accessibilityRole="button"> // i18n-data: t() key
                                <Text style={s.btnPrimaryText}>
                                    {t("احجز")} {tier} Coins
                                </Text>
                            </TouchableOpacity>
                        ))}
                {!!mine.staked && !past && (
                    <TouchableOpacity disabled={busy} style={s.btn}
                        onPress={() => act(`/viewings/${encId(viewingRec.id)}/stake/code`, {},
                            "تم إنشاء رمز حضور جديد")} accessibilityRole="button"> // i18n-data: t() key
                        <Text style={s.btnText}>
                            {t("إظهار رمز حضوري")}
                        </Text>
                    </TouchableOpacity>
                )}
            </View>
            {hasStake && viewingRec.status === "accepted" && (
                <View style={s.row}>
                    <TextInput value={otherCode}
                        onChangeText={(v) => setOtherCode(textOf(v, 2000))}
                        keyboardType="numeric" maxLength={6}
                        accessibilityLabel={t("رمز حضور الطرف الآخر")}
                        placeholder={t("رمز حضور الطرف الآخر")}
                        placeholderTextColor={safeColors.textMuted}
                        style={s.input} />
                    <TouchableOpacity disabled={busy}
                        testID={`stake-checkin-${viewingRec.id}`}
                        style={[s.btn, s.btnPrimary]}
                        onPress={() => act(`/viewings/${encId(viewingRec.id)}/check-in`,
                            textOf(otherCode, 6).trim() ? { code: textOf(otherCode, 6).trim() } : {},
                            "تم تسجيل حضورك")} accessibilityRole="button"> // i18n-data: t() key
                        <Text style={s.btnPrimaryText}>
                            {t("سجّل حضوري")}
                        </Text>
                    </TouchableOpacity>
                </View>
            )}
        </View>
    );
}

export function PriceDropLabelMobile({ listing }) {
    const t = tOf(recOf(useI18n()).t);
    const label = recOf(recOf(listing).auto_price_drop);
    if (!label.active) return null;
    return (
        <Text testID="price-drop-label" style={s.dropLabel}>
            {t("السعر ينخفض تلقائيًا")} {pctOf(label.pct)}% {t("كل")}{" "}
            {Math.round(clampOf(label.interval_days, 1, 365))} {t("يوم")}
            {dateTextOf(label.next_drop_at)
                ? ` · ${t("التخفيض القادم")} ${dateTextOf(label.next_drop_at)}`
                : ""}
        </Text>
    );
}

export function PriceDropPanelMobile({ listing }) {
    const listingId = idOf(recOf(listing).id); // missing-id: no action
    const t = tOf(recOf(useI18n()).t);
    const [schedule, setSchedule] = useState(null);
    const [form, setForm] = useState({ pct: "5", interval_days: "7", floor_price: "" });
    const [busy, setBusy] = useState(false);
    const load = useCallback(() => {
        if (!listingId) { setSchedule(null); return; }
        api.get(`/listings/${encId(listingId)}/price-drop-schedule`)
            .then(({ data }) => setSchedule(recOf(data).schedule ? recOf(recOf(data).schedule) : null))
            .catch(() => setSchedule(null));
    }, [listingId]);
    useEffect(() => { load(); }, [load]);
    const run = async (fn, successKey) => {
        if (busy || !listingId || !tapGuard("novel-price-drop")) return; // double-tap guard
        setBusy(true);
        try { await fnOf(fn)(); Alert.alert(t(successKey)); load(); }
        catch (e) { Alert.alert(formatApiError(e) || t("تعذر تنفيذ الإجراء")); }
        finally { setBusy(false); }
    };
    const numField = (key, label) => (
        <View style={s.numWrap}>
            <Text style={s.hint}>{label}</Text>
            <TextInput value={textOf(recOf(form)[key], 20)} keyboardType="numeric"
                accessibilityLabel={label}
                onChangeText={(v) => setForm({ ...recOf(form), [key]: textOf(v, 20) })}
                placeholderTextColor={safeColors.textMuted} style={s.input} maxLength={2000} />
        </View>
    );
    return (
        <View testID="price-drop-panel" style={s.box}>
            <Text style={s.title}>{t("جدولة تخفيض السعر تلقائيًا")}</Text>
            <Text style={s.hint}>
                {t("اختر نسبة ومدة وحدًا أدنى للسعر؛ يُخفَّض السعر تلقائيًا ويُبلَّغ المهتمون، وتتوقف الجدولة عند الحجز أو البيع. الحد الأدنى لا يظهر للمشترين.")}
            </Text>
            {!!schedule && (
                <Text style={s.body}>
                    {pctOf(schedule.pct)}% {t("كل")} {Math.round(clampOf(schedule.interval_days, 1, 365))} {t("يوم")}
                    {" · "}{t("الحد الأدنى")}: {moneyOf(schedule.floor_price) ?? 0}
                    {" · "}{knownLabelOf({ active: t("نشطة"), paused: t("موقوفة مؤقتًا") }, schedule.status, t("حالة الجدولة"))}
                    {schedule.status === "active" && dateTimeTextOf(schedule.next_drop_at)
                        ? ` · ${t("التخفيض القادم")} ${dateTimeTextOf(schedule.next_drop_at)}`
                        : ""}
                </Text>
            )}
            <View style={s.row}>
                {numField("pct", t("النسبة %"))}
                {numField("interval_days", t("كل كم يوم"))}
                {numField("floor_price", t("الحد الأدنى للسعر"))}
            </View>
            <View style={s.row}>
                <TouchableOpacity disabled={busy} testID="price-drop-save"
                    style={[s.btn, s.btnPrimary]}
                    onPress={() => run(() => api.put(
                        `/listings/${encId(listingId)}/price-drop-schedule`, {
                            pct: Math.round(clampOf(form.pct, 1, 90)),
                            interval_days: Math.round(clampOf(form.interval_days, 1, 365)),
                            floor_price: moneyOf(form.floor_price) ?? 0,
                        }), "تم تفعيل جدولة التخفيض")} accessibilityRole="button"> // i18n-data: t() key
                    <Text style={s.btnPrimaryText}>{t("تفعيل الجدولة")}</Text>
                </TouchableOpacity>
                {schedule?.status === "active" && (
                    <TouchableOpacity disabled={busy} style={s.btn}
                        onPress={() => run(() => api.post(
                            `/listings/${encId(listingId)}/price-drop-schedule/pause`),
                            "تم إيقاف الجدولة مؤقتًا")} accessibilityRole="button"> // i18n-data: t() key
                        <Text style={s.btnText}>{t("إيقاف مؤقت")}</Text>
                    </TouchableOpacity>
                )}
                {schedule?.status === "paused" && (
                    <TouchableOpacity disabled={busy} style={s.btn}
                        onPress={() => run(() => api.post(
                            `/listings/${encId(listingId)}/price-drop-schedule/resume`),
                            "تم استئناف الجدولة")} accessibilityRole="button"> // i18n-data: t() key
                        <Text style={s.btnText}>{t("استئناف")}</Text>
                    </TouchableOpacity>
                )}
                {!!schedule && (
                    <TouchableOpacity disabled={busy} style={s.btn}
                        onPress={() => run(() => api.delete(
                            `/listings/${encId(listingId)}/price-drop-schedule`),
                            "تم إلغاء الجدولة")} accessibilityRole="button"> // i18n-data: t() key
                        <Text style={s.btnText}>{t("إلغاء الجدولة")}</Text>
                    </TouchableOpacity>
                )}
            </View>
        </View>
    );
}

export function WantedMatchesMobile({ request, navigation, onChanged }) {
    const requestRec = recOf(request);
    const requestId = idOf(requestRec.id); // missing-id: no action
    const t = tOf(recOf(useI18n()).t);
    const [items, setItems] = useState(null);
    const [busy, setBusy] = useState(false);
    const load = useCallback(() => {
        if (!requestId) { setItems([]); return; }
        api.get(`/buy-requests/${encId(requestId)}/matches`)
            .then(({ data }) => setItems(rowsOf(recOf(data).items)))
            .catch(() => setItems([]));
    }, [requestRec.id]);
    useEffect(() => { load(); }, [load]);
    const run = async (fn, successKey) => {
        if (busy || !requestId || !tapGuard("novel-wanted")) return; // double-tap guard
        setBusy(true);
        try {
            await fnOf(fn)(); Alert.alert(t(successKey));
            load(); try { fnOf(onChanged)(); } catch {}
        } catch (e) { Alert.alert(formatApiError(e) || t("تعذر تنفيذ الإجراء")); }
        finally { setBusy(false); }
    };
    return (
        <View testID={`wanted-matches-${requestId}`} style={s.box}>
            <Text style={s.title}>
                {t("إعلانات مطابقة لطلبك")}
                {items !== null ? ` (${items.length})` : ""}
            </Text>
            {arrOf(items).length === 0 && items !== null && (
                <Text style={s.hint} accessibilityLiveRegion="polite">
                    {t("لا مطابقات بعد؛ سنبلّغك عند ظهور إعلان مطابق في دولتك")}
                </Text>
            )}
            {rowsOf(items).map((m) => {
                const matchListing = recOf(m.listing);
                const matchId = idOf(m.listing_id || matchListing.id);
                return (
                <TouchableOpacity key={idOf(m.id)}
                    onPress={() => { if (matchId) goNav(navigation,
                        "ListingDetail", { id: matchId }); }}>
                    <Text style={s.body}>
                        {textOf(matchListing.title || m.listing_title, 200)}
                        {moneyOf(matchListing.price) != null
                            ? ` · ${moneyOf(matchListing.price)} ${textOf(matchListing.currency, 8)}`
                            : ""}
                    </Text>
                </TouchableOpacity>
                );
            })}
            <View style={s.row}>
                <TouchableOpacity disabled={busy} style={s.btn}
                    onPress={() => run(() => api.put(
                        `/buy-requests/${encId(requestId)}/alerts`, {
                            alerts_enabled: requestRec.alerts_enabled === false,
                        }), "تم حفظ إعداد التنبيهات")} accessibilityRole="button"> // i18n-data: t() key
                    <Text style={s.btnText}>
                        {requestRec.alerts_enabled === false
                            ? t("تفعيل تنبيهات المطابقة")
                            : t("إيقاف تنبيهات المطابقة")}
                    </Text>
                </TouchableOpacity>
                {requestRec.status === "open" && (
                    <TouchableOpacity disabled={busy} style={s.btn}
                        onPress={() => run(() => api.post(
                            `/buy-requests/${encId(requestId)}/close`),
                            "تم إغلاق طلب الشراء")} accessibilityRole="button"> // i18n-data: t() key
                        <Text style={s.btnText}>{t("وجدته — إغلاق الطلب")}</Text>
                    </TouchableOpacity>
                )}
                <TouchableOpacity disabled={busy} style={s.btn}
                    testID={`buy-request-delete-${requestId}`}
                    onPress={() => run(() => api.delete(
                        `/buy-requests/${encId(requestId)}`),
                        "تم حذف طلب الشراء")} accessibilityRole="button"> // i18n-data: t() key
                    <Text style={s.btnText}>{t("حذف الطلب")}</Text>
                </TouchableOpacity>
            </View>
        </View>
    );
}

const s = StyleSheet.create({
    box: {
        borderWidth: 1, borderColor: safeColors.border,
        borderRadius: safeRadius.lg, padding: 10, gap: 6,
        backgroundColor: safeColors.surfaceElevated,
    },
    title: { fontSize: 13, fontWeight: "900", color: safeColors.text },
    hint: { fontSize: 12, color: safeColors.textMuted, lineHeight: 17 },
    body: { fontSize: 12, color: safeColors.text, lineHeight: 17 },
    row: { flexDirection: "row", flexWrap: "wrap", gap: 6,
           alignItems: "center" },
    btn: {
        paddingHorizontal: 12, paddingVertical: 7,
        borderRadius: safeRadius.full, borderWidth: 1,
        borderColor: safeColors.border,
        backgroundColor: safeColors.surface,
    },
    btnPrimary: {
        backgroundColor: safeColors.primary, borderColor: safeColors.primary,
    },
    btnText: { fontSize: 12, fontWeight: "800", color: safeColors.text },
    btnPrimaryText: {
        fontSize: 12, fontWeight: "800", color: safeColors.primaryFg,
    },
    input: {
        borderWidth: 1, borderColor: safeColors.border,
        borderRadius: safeRadius.full, paddingHorizontal: 12,
        paddingVertical: 7, fontSize: 12, color: safeColors.text,
        backgroundColor: safeColors.surface, minWidth: 140,
    },
    numWrap: { flex: 1, gap: 4, minWidth: 90 },
    dropLabel: {
        fontSize: 12, fontWeight: "800", color: safeColors.primary,
    },
});
