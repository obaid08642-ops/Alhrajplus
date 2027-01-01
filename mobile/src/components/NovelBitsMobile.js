// Novel features (mobile): price-drop label + owner schedule
// panel, wanted-ads matches. Mirrors web components/NovelBits.js.
// S06: no paid-exposure economy on any surface.
import { useCallback, useEffect, useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
    View, Text, TextInput, TouchableOpacity, StyleSheet, Image,
} from "react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
import { toLatinDigits } from "../latinDigits";
import { useThemeMode } from "../ThemeContext";
// --- watch-0512 hardening helpers (correct-data behaviour preserved) ---
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const arrOf = (v) => (Array.isArray(v) ? v : []);
const textOf = (v, cap = 200) => (typeof v === "string" || typeof v === "number"
  ? String(v).replace(/[\u0000-\u001F\u007F]/g, " ").slice(0, cap) : "");
const finiteOf = (v, fb = 0) => { const n = Number(typeof v === "string" ? toLatinDigits(v) : v); return Number.isFinite(n) ? n : fb; };
const clampOf = (v, lo, hi) => Math.min(hi, Math.max(lo, finiteOf(v, lo)));
const countOf = (v) => Math.round(clampOf(v, 0, 1000000000));
const pctOf = (v) => Math.round(clampOf(v, 0, 100));
const moneyOf = (v) => { const n = Number(toLatinDigits(String(v ?? "")).replace(/[^0-9.]/g, ""));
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
const paletteOf = (p) => ({ bg: colors.surface, background: colors.surface, surface: colors.surface,
  surfaceCard: colors.surface, surfaceElevated: colors.surfaceSunken, border: colors.border,
  text: colors.brandBlack, textMuted: colors.textMuted, primary: colors.success, primaryHover: colors.success,
  primaryFg: colors.surface, accent: colors.warning, secondary: colors.brandBlack, danger: colors.danger,
  success: colors.success, ...recOf(p) });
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
  try { navigation?.navigate?.(route, params); } catch {}
};

const NAV_ROUTES = ["ListingDetail", "Chat"];
const safeColors = { bg: colors.surface, background: colors.surface, surface: colors.surface,
  surfaceCard: colors.surface, surfaceElevated: colors.surfaceSunken, border: colors.border,
  text: colors.brandBlack, textMuted: colors.textMuted, primary: colors.success, primaryDeep: colors.success,
  primaryHover: colors.success, primaryFg: colors.surface, accent: colors.warning,
  secondary: colors.brandBlack, danger: colors.danger, success: colors.success,
  ...recOf(colors) };
const safeRadius = { sm: 6, md: 10, lg: 14, xl: 20, full: 999, ...recOf(radius) };


export function PriceDropLabelMobile({ listing }) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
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

export function PriceDropPanelMobile({ listing }) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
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
        try { await fnOf(fn)(); showFeedback(t(successKey)); load(); }
        catch (e) { showFeedback(formatApiError(e) || t("تعذر تنفيذ الإجراء")); }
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

export function WantedMatchesMobile({ request, navigation, onChanged }) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const requestRec = recOf(request);
    const requestId = idOf(requestRec.id); // missing-id: no action
    const t = tOf(recOf(useI18n()).t);
    const [items, setItems] = useState(null);
    const [responses, setResponses] = useState([]);
    const [busy, setBusy] = useState(false);
    const load = useCallback(() => {
        if (!requestId) { setItems([]); return; }
        api.get(`/buy-requests/${encId(requestId)}/matches`)
            .then(({ data }) => setItems(rowsOf(recOf(data).items)))
            .catch(() => setItems([]));
        api.get(`/buy-requests/${encId(requestId)}/responses`)
            .then(({ data }) => setResponses(rowsOf(recOf(data).items)))
            .catch(() => setResponses([]));
    }, [requestRec.id]);
    useEffect(() => { load(); }, [load]);
    const run = async (fn, successKey) => {
        if (busy || !requestId || !tapGuard("novel-wanted")) return; // double-tap guard
        setBusy(true);
        try {
            await fnOf(fn)(); showFeedback(t(successKey));
            load(); try { fnOf(onChanged)(); } catch {}
        } catch (e) { showFeedback(formatApiError(e) || t("تعذر تنفيذ الإجراء")); }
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
                <TouchableOpacity key={idOf(m.id)} style={s.row}
                    onPress={() => { if (matchId) goNav(navigation,
                        "ListingDetail", { id: matchId }); }}>
                    {!!arrOf(matchListing.images)[0] && (
                        <Image source={{ uri: textOf(arrOf(matchListing.images)[0], 1000) }}
                            style={s.thumb} />
                    )}
                    <Text style={s.body}>
                        {textOf(matchListing.title || m.listing_title, 200)}
                        {moneyOf(matchListing.price) != null
                            ? ` · ${moneyOf(matchListing.price)} ${textOf(matchListing.currency, 8)}`
                            : ""}
                        {textOf(matchListing.city_name || matchListing.city, 80)
                            ? ` · ${textOf(matchListing.city_name || matchListing.city, 80)}` : ""}
                    </Text>
                </TouchableOpacity>
                );
            })}
            {responses.length > 0 && (
                <View testID={`buy-responses-${requestId}`}>
                    <Text style={s.title}>{t("ردود البائعين")} ({responses.length})</Text>
                    {responses.map((r) => {
                        const rl = recOf(r.listing);
                        return (
                            <View key={idOf(r.id)} style={s.box}>
                                <Text style={s.body}>
                                    {textOf(recOf(r.responder).name || r.responder_name, 120)}
                                </Text>
                                <Text style={s.hint}>{textOf(r.message, 2000)}</Text>
                                <View style={s.row}>
                                    {!!idOf(rl.id || r.listing_id) && (
                                        <TouchableOpacity style={s.btn} accessibilityRole="button"
                                            onPress={() => goNav(navigation, "ListingDetail",
                                                { id: idOf(rl.id || r.listing_id) })}>
                                            <Text style={s.btnText}>
                                                {textOf(rl.title, 120) || t("إعلان البائع")}
                                            </Text>
                                        </TouchableOpacity>
                                    )}
                                    {!!idOf(r.responder_id) && (
                                        <TouchableOpacity style={s.btn} accessibilityRole="button"
                                            onPress={() => goNav(navigation, "Chat",
                                                { to: idOf(r.responder_id) })}>
                                            <Text style={s.btnText}>{t("محادثة")}</Text>
                                        </TouchableOpacity>
                                    )}
                                </View>
                            </View>
                        );
                    })}
                </View>
            )}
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

const makeStyles_s = (palette) => StyleSheet.create({
    box: {
        borderWidth: 1, borderColor: palette.border,
        borderRadius: safeRadius.lg, padding: 10, gap: 6,
        backgroundColor: palette.surfaceElevated,
    },
    title: { fontSize: 14, fontWeight: "700", color: palette.text },
    hint: { fontSize: 12, color: palette.textMuted, lineHeight: 17 },
    body: { fontSize: 12, color: palette.text, lineHeight: 17 },
    row: { flexDirection: "row", flexWrap: "wrap", gap: 6,
           alignItems: "center" },
    btn: { minHeight: 44, justifyContent: "center",
        paddingHorizontal: 12, paddingVertical: 7,
        borderRadius: safeRadius.full, borderWidth: 1,
        borderColor: palette.border,
        backgroundColor: palette.surface,
    },
    btnPrimary: {
        backgroundColor: palette.primary, borderColor: palette.primary,
    },
    btnText: { fontSize: 12, fontWeight: "700", color: palette.text },
    btnPrimaryText: {
        fontSize: 12, fontWeight: "700", color: palette.primaryFg,
    },
    input: {
        borderWidth: 1, borderColor: palette.border,
        borderRadius: safeRadius.full, paddingHorizontal: 12,
        paddingVertical: 7, fontSize: 16, color: palette.text,
        backgroundColor: palette.surface, minWidth: 140,
    },
    numWrap: { flex: 1, gap: 4, minWidth: 90 },
    thumb: { width: 44, height: 44, borderRadius: 8 },
    dropLabel: {
        fontSize: 12, fontWeight: "700", color: palette.primaryText,
    },
});
