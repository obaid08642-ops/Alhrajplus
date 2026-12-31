import { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import api from "../api";
import { colors, shadow } from "../theme";
import { useI18n, tr as globalTr } from "../I18nContext";
import MyListingPickerMobile from "./MyListingPickerMobile";
import { useThemeMode } from "../ThemeContext";

// Phase1 feature audit (mobile mirror of web SellerFeaturePanels):
// price-drop schedule list, per-listing offers, discovery profile and
// my location shares — backend features that had no UI.

export function sfRecordOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
// Throwing getters / null or throwing contexts must never crash the
// seller panels: every external read degrades, text falls back to Arabic.
const safeGet = (o, k) => { try { return o?.[k]; } catch { return undefined; } };
const safeSet = (fn, v) => { try { if (typeof fn === "function") fn(v); } catch { /* degrade */ } };
const safeCap = (cap, dflt) => (Number.isSafeInteger(cap) && cap > 0
  ? Math.min(cap, 2000) : dflt);
const CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
export function sfIdOf(v) {
  if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? String(v) : null;
  if (typeof v !== "string" || v.length > 160) return null;
  const s = v.trim();
  return s && s !== "." && s !== ".." && s.length <= 128
    && !/[\s\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069/\\?#]/.test(s) ? s : null;
}
export function sfRowsOf(v) {
  if (!Array.isArray(v)) return [];
  const out = []; const seen = new Set();
  let len = 0;
  try { len = Math.min(v.length, 200); } catch { return []; }
  for (let i = 0; i < len && out.length < 50; i++) {
    let row;
    try { row = v[i]; } catch { continue; }
    const r = sfRecordOf(row);
    const id = sfIdOf(safeGet(r, "id"));
    if (!id || seen.has(id)) continue;
    seen.add(id); out.push(r);
  }
  return Object.freeze(out);
}
export function sfTextOf(v, cap) {
  const max = safeCap(cap, 200);
  if (typeof v === "string") return v.replace(CTRL_RE, " ").slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
  return "";
}
export function sfNumberOf(v) {
  if (typeof v === "number") return Number.isFinite(v) && Math.abs(v) <= 1e12 ? v : null;
  if (typeof v === "string" && v.length <= 40 && /^-?\d+(\.\d+)?$/.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isFinite(n) && Math.abs(n) <= 1e12 ? n : null;
  }
  return null;
}
export function sfDateOf(v, len) {
  if (typeof v !== "string" || v.length > 64) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})(?=$|[T ])/.exec(v);
  if (!m) return "";
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return "";
  return v.slice(0, safeCap(len, 10));
}
export function sfCountryOf(v) {
  return typeof v === "string" && v.length <= 8 && /^[A-Za-z]{2}$/.test(v.trim())
    ? v.trim().toUpperCase() : undefined;
}
export function sfScoreOf(v) {
  const n = sfNumberOf(v);
  return n === null ? null : Math.min(100, Math.max(0, n));
}
export function sfMissingOf(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  let len = 0;
  try { len = Math.min(v.length, 50); } catch { return []; }
  for (let i = 0; i < len && out.length < 20; i++) {
    let x;
    try { x = v[i]; } catch { continue; }
    const text = sfTextOf(x, 120).trim();
    if (text && !out.includes(text)) out.push(text);
  }
  return Object.freeze(out);
}
export function sfProfileOf(v) {
  const r = sfRecordOf(v);
  const score = sfScoreOf(safeGet(r, "quality_score"));
  const missing = sfMissingOf(safeGet(r, "missing"));
  return score === null && missing.length === 0 ? null
    : Object.freeze({ quality_score: score, missing });
}
export function sfTranslateOf(t, key) {
  const fallback = typeof key === "string" ? key.slice(0, 500) : "";
  if (typeof t !== "function") return fallback;
  try {
    const v = t(key);
    return typeof v === "string" && v.trim() && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(v)
      ? v.slice(0, 500) : fallback;
  } catch (_) { return fallback; }
}
export function tr(key) {
  return sfTranslateOf(globalTr, key);
}
function sfGet(path, params) {
  try {
    const get = safeGet(api, "get");
    if (typeof get !== "function") return Promise.reject(new Error("api"));
    return Promise.resolve(get.call(api, path, params ? { params } : undefined));
  } catch (e) { return Promise.reject(e); }
}
export function sfNavigateOf(navigation, id) {
  const cleanId = sfIdOf(id);
  const navigate = safeGet(sfRecordOf(navigation), "navigate");
  if (!cleanId || typeof navigate !== "function") return false;
  try {
    const r = navigate.call(navigation, "ListingDetail", { id: cleanId });
    try {
      if (r && typeof r.catch === "function") r.catch(() => {});
    } catch { /* malformed thenable */ }
    return true;
  } catch { return false; }
}

export default function SellerFeaturePanelsMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const rec = sfRecordOf(props);
    const country = safeGet(rec, "country");
    const userId = safeGet(rec, "userId");
    const navigation = safeGet(rec, "navigation");
    let i18n = {};
    try { i18n = sfRecordOf(useI18n()); } catch { i18n = {}; }
    const t = safeGet(i18n, "t");
    const tr = (key) => sfTranslateOf(t, key);
    const cleanUserId = sfIdOf(userId);
    const cleanCountry = sfCountryOf(country);
    const [drops, setDrops] = useState(null);
    const [shares, setShares] = useState(null);
    const [listingId, setListingId] = useState("");
    const [offers, setOffers] = useState(null);
    const [profile, setProfile] = useState(null);
    const stopGuard = useRef(new Set());
    const cleanListingId = sfIdOf(listingId);
    const pickListing = (v) => safeSet(setListingId,
        typeof v === "string" ? v.slice(0, 128) : (sfIdOf(v) || ""));

    const loadShares = useCallback(() => {
        if (!cleanUserId) { safeSet(setShares, []); return; }
        sfGet("/chat/location-share")
            .then((res) => safeSet(setShares, sfRowsOf(safeGet(res, "data"))))
            .catch(() => safeSet(setShares, []));
    }, [cleanUserId]);

    useEffect(() => {
        if (!cleanUserId) { safeSet(setDrops, []); safeSet(setShares, []); return undefined; }
        let alive = true;
        sfGet("/users/me/price-drop-schedules", { country_code: cleanCountry })
            .then((res) => { if (alive) safeSet(setDrops, sfRowsOf(safeGet(sfRecordOf(safeGet(res, "data")), "items"))); })
            .catch(() => { if (alive) safeSet(setDrops, []); });
        try { loadShares(); } catch { /* degrade */ }
        return () => { alive = false; };
    }, [cleanCountry, loadShares, cleanUserId]);

    useEffect(() => {
        if (!cleanListingId) { safeSet(setOffers, null); safeSet(setProfile, null); return undefined; }
        let alive = true;
        sfGet(`/listings/${encodeURIComponent(cleanListingId)}/offers`, { country_code: cleanCountry })
            .then((res) => { if (alive) safeSet(setOffers, sfRowsOf(safeGet(res, "data"))); })
            .catch(() => { if (alive) safeSet(setOffers, []); });
        sfGet(`/listings/${encodeURIComponent(cleanListingId)}/discovery-profile`)
            .then((res) => { if (alive) safeSet(setProfile, sfProfileOf(safeGet(res, "data"))); })
            .catch(() => { if (alive) safeSet(setProfile, null); });
        return () => { alive = false; };
    }, [cleanListingId, cleanCountry]);

    const stopShare = async (id) => {
        const cleanId = sfIdOf(id);
        if (!cleanId || stopGuard.current.has(cleanId)) return;
        stopGuard.current.add(cleanId);
        try {
            const post = safeGet(api, "post");
            if (typeof post !== "function") return;
            await post.call(api, `/chat/location-share/${encodeURIComponent(cleanId)}/stop`);
            try { loadShares(); } catch { /* degrade */ }
        } catch (_) {} finally { stopGuard.current.delete(cleanId); }
    };
    const navAtRef = useRef(0);
    const openListing = (id) => {
        const now = Date.now();
        if (now - navAtRef.current < 800) return false;
        navAtRef.current = now;
        const ok = sfNavigateOf(navigation, id);
        if (!ok) navAtRef.current = 0;
        return ok;
    };
    const dropsTitle = tr("جدولة تخفيض السعر تلقائيًا");
    const offersTitle = tr("عروض إعلان محدد");
    const sharesTitle = tr("مشاركة الموقع (بعد إتمام الصفقة)");
    const loadingText = tr("جاري التحميل...");
    const listingLabel = tr("إعلان");
    const stopLabel = tr("إيقاف المشاركة");
    const shadowCard = safeGet(shadow, "card");
    const dropRows = drops === null ? null : sfRowsOf(drops);
    const shareRows = shares === null ? null : sfRowsOf(shares);
    const profileMissing = profile ? sfMissingOf(safeGet(profile, "missing")) : [];
    const profileScore = profile ? sfScoreOf(safeGet(profile, "quality_score")) : null;

    return (
        <View style={{ gap: 16 }}>
            <View testID="dashboard-price-drops" style={[s.section, shadowCard]}>
                <Text style={s.title} accessibilityRole="text" accessibilityLabel={dropsTitle}>{dropsTitle}</Text>
                {dropRows === null ? <Text style={s.muted} accessibilityRole="text" accessibilityLabel={loadingText}>{loadingText}</Text>
                    : dropRows.length === 0 ? <Text style={s.muted} accessibilityRole="text">{tr("لا جدولة تخفيض نشطة أو متوقفة")}</Text>
                    : dropRows.map((d) => {
                        const pct = sfNumberOf(safeGet(d, "pct"));
                        const interval = sfNumberOf(safeGet(d, "interval_days"));
                        const nextAt = sfDateOf(safeGet(d, "next_drop_at"), 10);
                        const dropLine = `${pct === null ? "" : pct}% · ${interval === null ? "" : interval} ${tr("يوم")} · ${tr("الحالة")}: ${sfTextOf(safeGet(d, "status"), 60)}${nextAt ? ` · ${tr("التخفيض القادم")}: ${nextAt}` : ""}`;
                        return (
                        <TouchableOpacity key={sfIdOf(safeGet(d, "id"))} accessibilityRole="button" hitSlop={8}
                            accessibilityLabel={`${listingLabel}: ${dropLine}`}
                            onPress={() => openListing(safeGet(d, "listing_id"))}>
                            <Text style={s.line}>{dropLine}</Text>
                        </TouchableOpacity>
                        );
                    })}
            </View>

            <View testID="dashboard-listing-offers" style={[s.section, shadowCard]}>
                <Text style={s.title} accessibilityRole="text" accessibilityLabel={offersTitle}>{offersTitle}</Text>
                <MyListingPickerMobile value={typeof listingId === "string" ? listingId : ""} onChange={pickListing} />
                {!!cleanListingId && Array.isArray(offers) && offers.length === 0 && (
                    <Text style={s.muted} accessibilityRole="text">{tr("لا عروض على هذا الإعلان بعد")}</Text>
                )}
                {sfRowsOf(offers).map((o) => {
                    const amount = sfNumberOf(safeGet(o, "amount"));
                    const message = sfTextOf(safeGet(o, "message"), 500);
                    const offerLine = `${(amount === null ? 0 : amount).toLocaleString()} · ${tr("الحالة")}: ${sfTextOf(safeGet(o, "status"), 60)}${message ? ` · ${message}` : ""}`;
                    return (
                    <Text key={sfIdOf(safeGet(o, "id"))} style={s.line} accessibilityRole="text" accessibilityLabel={offerLine}>
                        {offerLine}
                    </Text>
                    );
                })}
                {!!profile && (
                    <View testID="dashboard-discovery-profile">
                        <Text style={s.line} accessibilityRole="text">
                            {tr("جاهزية الظهور والاكتشاف")} · {tr("درجة الجاهزية")}: {profileScore === null ? "" : profileScore}/100
                        </Text>
                        {profileMissing.length > 0 && (
                            <Text style={s.muted} accessibilityRole="text">
                                {tr("نقاط تحتاج تحسينًا")}: {profileMissing.join(", ")}
                            </Text>
                        )}
                    </View>
                )}
            </View>

            <View testID="dashboard-location-shares" style={[s.section, shadowCard]}>
                <Text style={s.title} accessibilityRole="text" accessibilityLabel={sharesTitle}>{sharesTitle}</Text>
                {shareRows === null ? <Text style={s.muted} accessibilityRole="text" accessibilityLabel={loadingText}>{tr("جاري التحميل...")}</Text>
                    : shareRows.length === 0 ? <Text style={s.muted} accessibilityRole="text">{tr("لا مشاركات موقع")}</Text>
                    : shareRows.map((sh) => {
                        const active = safeGet(sh, "active") === true;
                        const expires = sfDateOf(safeGet(sh, "expires_at"), 16);
                        const shareLine = `${active ? tr("مشاركة نشطة") : tr("انتهت المشاركة")}${expires ? ` · ${expires.replace("T", " ")}` : ""}`;
                        return (
                        <View key={sfIdOf(safeGet(sh, "id"))} style={s.row}>
                            <Text style={s.line} accessibilityRole="text" accessibilityLabel={shareLine}>
                                {shareLine}
                            </Text>
                            {active && cleanUserId && sfIdOf(safeGet(sh, "sender_id")) === cleanUserId && (
                                <TouchableOpacity accessibilityRole="button"
                                    accessibilityLabel={stopLabel}
                                    testID={`stop-share-${sfIdOf(safeGet(sh, "id"))}`}
                                    onPress={() => stopShare(safeGet(sh, "id"))} style={s.stopBtn}>
                                    <Text style={s.stopText}>{tr("إيقاف المشاركة")}</Text>
                                </TouchableOpacity>
                            )}
                        </View>
                        );
                    })}
            </View>
        </View>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    section: {
        backgroundColor: safeGet(colors, "surface"), borderWidth: 1,
        borderColor: safeGet(colors, "border"), borderRadius: 20, padding: 16, gap: 8,
    },
    title: { color: safeGet(colors, "text"), fontSize: 16, fontWeight: "700" },
    line: { color: safeGet(colors, "text"), fontSize: 14 },
    muted: { color: safeGet(colors, "textMuted"), fontSize: 14 },
    row: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
    stopBtn: {
        borderWidth: 1, borderColor: palette.dangerBg, borderRadius: 12,
        paddingHorizontal: 12, minHeight: 48, justifyContent: "center",
    },
    stopText: { color: palette.danger, fontWeight: "700", fontSize: 12 },
});
