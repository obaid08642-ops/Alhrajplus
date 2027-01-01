// Reaudit 2026-12-12 gaps hub (mobile mirror of web ReauditGapsPage):
// illustrative finance calculator, price trends, seller analytics,
// auto-reply, bundle preset, bulk CSV import (paste), shared
// collections, trade-ins, scheduled renew, multi-location
// search, share-pack and entity lookup — full mirror of the web hub
// (Axis D parity; same endpoints, same labels).
import { useCallback, useEffect, useRef, useState } from "react";
import {
    View, Text, ScrollView, TouchableOpacity, TextInput, StyleSheet,
} from "react-native";
import api, { formatApiError } from "../api";
import { colors, shadow } from "../theme";
import { useCountry } from "../CountryContext";
import { useAuth } from "../AuthContext";
import { useI18n } from "../I18nContext";
import MyListingPickerMobile from "../components/MyListingPickerMobile";
import * as DocumentPicker from "expo-document-picker";
import { useThemeMode } from "../ThemeContext";
import { toLatinDigits } from "../latinDigits";
import { SITE_URL } from "../siteConfig";
function field(obj, key) {
  try { return obj?.[key]; } catch (_) { return undefined; }
}
function recordOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
function plainCopyOf(v) {
  const rec = recordOf(v);
  const out = {};
  let keys = [];
  try { keys = Object.keys(rec).slice(0, 200); } catch (_) { keys = []; }
  for (const key of keys) out[key] = field(rec, key);
  return out;
}
function safeHookValue(fn) {
  try { return fn(); } catch (_) { return null; }
}
function textOf(v, max = 500) {
  if (typeof v === "string") return v.slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
  return "";
}
function idOf(v) {
  return textOf(v, 200).trim();
}
function rowsOf(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const row of v.slice(0, 500)) {
    if (row && typeof row === "object" && !Array.isArray(row)) out.push(plainCopyOf(row));
  }
  return out;
}
function itemsOf(data) {
  const direct = rowsOf(data);
  return direct.length || Array.isArray(data) ? direct : rowsOf(field(data, "items"));
}
function finiteOf(v, fallback = 0) {
  try {
    const num = typeof v === "number" || typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(num) ? num : fallback;
  } catch (_) { return fallback; }
}
function numberTextOf(v) {
  return finiteOf(v, 0).toLocaleString("en-US");
}
function errorTextOf(err, fallback) {
  try {
    const detail = field(field(field(err, "response"), "data"), "detail");
    const formatted = typeof formatApiError === "function" ? formatApiError(detail) : textOf(detail);
    return textOf(formatted) || fallback;
  } catch (_) { return fallback; }
}
function navigateOf(nav, route, params) {
  try {
    const navigate = field(nav, "navigate");
    if (typeof navigate === "function") navigate(route, params);
  } catch (_) {}
}
function useSafeT() {
  const tRaw = field(safeHookValue(useI18n), "t");
  return useCallback((v) => {
    try {
      const r = typeof tRaw === "function" ? tRaw(v) : v;
      return typeof r === "string" && r ? r.slice(0, 500) : v;
    } catch (_) { return v; }
  }, [tRaw]);
}
function safeUserOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? plainCopyOf(v) : null;
}

const safeColors = plainCopyOf(colors);
const shadowCard = recordOf(field(shadow, "card"));


export function ReauditGapsScreen(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const t = useSafeT();
    const country = textOf(field(safeHookValue(useCountry), "country"), 20);
    const user = safeUserOf(field(safeHookValue(useAuth), "user"));
    const userId = idOf(field(user, "id"));
    const routeParams = plainCopyOf(field(plainCopyOf(props), "route")?.params);
    const inviteCollectionId = idOf(field(routeParams, "collectionId"));
    const inviteToken = textOf(field(routeParams, "collectionInvite"), 128).trim();
    const [inviteDone, setInviteDone] = useState(false);
    const aliveRef = useRef(true);
    const loadSeqRef = useRef(0);
    const busyRef = useRef(new Set());
    useEffect(() => () => { aliveRef.current = false; }, []);
    const once = async (key, fn) => {
        if (busyRef.current.has(key)) return; // double-tap action guard
        busyRef.current.add(key);
        try { await fn(); } catch (_) {} finally { busyRef.current.delete(key); }
    };
    const [error, setError] = useState("");
    const [calc, setCalc] = useState({ price: "", down_payment: "", months: "12", annual_rate_pct: "" });
    const [calcOut, setCalcOut] = useState(null);
    const [trend, setTrend] = useState(null);
    const [analytics, setAnalytics] = useState(null);
    const [collections, setCollections] = useState([]);
    const [tradeIns, setTradeIns] = useState([]);
    const [notice, setNotice] = useState("");
    const [csv, setCsv] = useState("");
    const [preview, setPreview] = useState(null);
    const [autoReply, setAutoReply] = useState({ enabled: false, template: "" });
    const [tiers, setTiers] = useState({ 2: "", 3: "", 5: "" });
    const [collectionTitle, setCollectionTitle] = useState("");
    const [places, setPlaces] = useState("");
    const [placeResults, setPlaceResults] = useState([]);
    const [listingId, setListingId] = useState("");
    const [sharePack, setSharePack] = useState(null);
    const [entityName, setEntityName] = useState("");
    const [entity, setEntity] = useState(null);
    const [collectionDetail, setCollectionDetail] = useState(null);
    const [invitePath, setInvitePath] = useState("");
    const [importRuns, setImportRuns] = useState([]);
    const [importReport, setImportReport] = useState(null);
    const [scheduledRenews, setScheduledRenews] = useState([]);

    const load = useCallback(async () => {
        const seq = ++loadSeqRef.current;
        const current = () => aliveRef.current && loadSeqRef.current === seq;
        const results = await Promise.all([
            api.get("/market/price-trend", { params: { country_code: country, months: 12 } }).catch(() => null),
            user ? api.get("/seller/analytics", { params: { days: 30 } }).catch(() => null) : null,
            user ? api.get("/collections/mine").catch(() => null) : null,
            user ? api.get("/seller/trade-ins").catch(() => null) : null,
            user ? api.get("/seller/auto-reply").catch(() => null) : null,
            user ? api.get("/seller/import-runs").catch(() => null) : null,
            user ? api.get("/seller/scheduled-renews").catch(() => null) : null,
        ]);
        if (!current()) return;
        const dataOf = (r) => field(plainCopyOf(r), "data");
        const [tr2, a, col, ti, ar, ir, sr] = Array.isArray(results) ? results : [];
        if (tr2) setTrend(plainCopyOf(dataOf(tr2)));
        if (a) setAnalytics(plainCopyOf(dataOf(a)));
        if (col) setCollections(itemsOf(dataOf(col)));
        if (ti) setTradeIns(itemsOf(dataOf(ti)));
        if (ar) {
            const reply = plainCopyOf(dataOf(ar));
            setAutoReply({ enabled: !!field(reply, "enabled"), template: textOf(field(reply, "template"), 1000) });
        }
        if (ir) setImportRuns(itemsOf(dataOf(ir)));
        if (sr) setScheduledRenews(itemsOf(dataOf(sr)));
    }, [country, user]);
    useEffect(() => { load(); }, [load]);

    const runCalc = async () => {
        const calcSafe = plainCopyOf(calc);
        const price = finiteOf(toLatinDigits(textOf(field(calcSafe, "price"), 30)).trim(), NaN);
        const downPayment = finiteOf(toLatinDigits(textOf(field(calcSafe, "down_payment"), 30)).trim() || "0", NaN);
        const months = finiteOf(toLatinDigits(textOf(field(calcSafe, "months"), 10)).trim(), NaN);
        const rate = finiteOf(toLatinDigits(textOf(field(calcSafe, "annual_rate_pct"), 10)).trim() || "0", NaN);
        if (!Number.isFinite(price) || price < 0 || !Number.isFinite(downPayment) || downPayment < 0
            || !Number.isFinite(months) || months < 1 || months > 600
            || !Number.isFinite(rate) || rate < 0 || rate > 1000) {
            if (aliveRef.current) setError(t("أدخل أرقامًا صحيحة للحاسبة"));
            return;
        }
        if (aliveRef.current) setError("");
        try {
            const r = await api.post("/tools/finance-calculator", {
                price, down_payment: downPayment,
                months: Math.floor(months), annual_rate_pct: rate, fees: 0,
            });
            if (aliveRef.current) setCalcOut(plainCopyOf(field(plainCopyOf(r), "data")));
        } catch (e) {
            if (aliveRef.current) setError(errorTextOf(e, t("تعذر تنفيذ الإجراء")));
        }
    };

    const fail = (e) => { if (aliveRef.current) setError(errorTextOf(e, t("تعذر تنفيذ الإجراء"))); };
    const bulkPreview = async () => {
        setError(""); setNotice("");
        try { const r = await api.post("/seller/bulk-import/preview", { csv_text: textOf(csv, 500000), country_code: country }); if (aliveRef.current) setPreview(plainCopyOf(field(plainCopyOf(r), "data"))); }
        catch (e) { fail(e); }
    };
    const bulkCommit = async () => {
        setError("");
        try {
            const r = await api.post("/seller/bulk-import/commit", { csv_text: textOf(csv, 500000), country_code: country });
            const result = plainCopyOf(field(plainCopyOf(r), "data"));
            if (aliveRef.current) {
                setNotice(`${t("تم الاستيراد")}: ${numberTextOf(field(result, "created"))} / ${numberTextOf(field(result, "updated"))} / ${numberTextOf(field(result, "deleted"))}`);
                setPreview(null);
            }
            load();
        } catch (e) { fail(e); }
    };
    const saveAutoReply = async () => {
        setError("");
        try { await api.put("/seller/auto-reply", { enabled: !!field(plainCopyOf(autoReply), "enabled"), template: textOf(field(plainCopyOf(autoReply), "template"), 1000) }); if (aliveRef.current) setNotice(t("تم حفظ الرد الآلي")); }
        catch (e) { fail(e); }
    };
    const previewReply = async () => {
        setError("");
        try { const r = await api.post("/seller/auto-reply/preview", { enabled: !!field(plainCopyOf(autoReply), "enabled"), template: textOf(field(plainCopyOf(autoReply), "template"), 1000) }); if (aliveRef.current) setNotice(textOf(field(plainCopyOf(field(plainCopyOf(r), "data")), "preview"), 1000)); }
        catch (e) { fail(e); }
    };
    const saveTiers = async () => {
        setError("");
        const body = {};
        Object.entries(plainCopyOf(tiers)).forEach(([k, v]) => {
            const num = finiteOf(textOf(v, 10).trim(), NaN);
            if (textOf(v, 10).trim() !== "" && Number.isFinite(num) && num >= 0 && num <= 100) body[k] = num;
        });
        try { await api.put("/seller/bundle-preset", { tiers: body, country_code: country }); if (aliveRef.current) setNotice(t("تم حفظ خصم الحزمة")); }
        catch (e) { fail(e); }
    };
    const createCollection = async () => {
        setError("");
        try {
            const title = textOf(collectionTitle, 200).trim();
            if (!title) { if (aliveRef.current) setError(t("أدخل اسم المجموعة")); return; }
            await api.post("/collections", { title, listing_ids: [], country_code: country });
            if (aliveRef.current) setCollectionTitle("");
            load();
        } catch (e) { fail(e); }
    };
    const joinCollection = async (id, token) => {
        setError("");
        try {
            const collectionId = idOf(id);
            const targetListingId = idOf(listingId);
            if (!collectionId) return; // empty-id: no fetch
            // Bare-id join is closed server-side (S15): a non-member
            // needs the owner's invite token. The in-list join row
            // (already a member) sends none; the invite-link banner
            // sends the token from the link. Adding a listing is a
            // separate optional step, not a join prerequisite.
            const invite = textOf(token, 128).trim();
            await api.post(`/collections/${encodeURIComponent(collectionId)}/join`,
                invite ? { invite_token: invite } : {});
            if (targetListingId) {
                await api.post(`/collections/${encodeURIComponent(collectionId)}/items`, { listing_id: targetListingId });
            }
            if (invite && aliveRef.current) {
                setInviteDone(true);
                setNotice(t("تم الانضمام إلى المجموعة"));
            }
            load();
            openCollection(collectionId);
        } catch (e) { fail(e); }
    };
    const openCollection = async (id) => {
        setError("");
        try {
            const collectionId = idOf(id);
            if (!collectionId) return; // empty-id: no fetch
            const r = await api.get(`/collections/${encodeURIComponent(collectionId)}`);
            const d = plainCopyOf(field(plainCopyOf(r), "data"));
            if (!aliveRef.current) return;
            setInvitePath("");
            setCollectionDetail({
                id: collectionId,
                title: textOf(field(d, "title"), 300),
                is_owner: field(d, "is_owner") === true,
                member_count: finiteOf(field(d, "member_count"), 0),
                member_ids: (Array.isArray(field(d, "member_ids")) ? field(d, "member_ids") : [])
                    .map((m) => idOf(m)).filter(Boolean).slice(0, 100),
                listings: rowsOf(field(d, "listings")).slice(0, 100),
            });
        } catch (e) { fail(e); }
    };
    const collectionAction = async (fn, after) => {
        setError("");
        try {
            const collectionId = idOf(field(plainCopyOf(collectionDetail), "id"));
            if (!collectionId) return;
            const r = await fn(collectionId);
            if (after && aliveRef.current) after(r);
        } catch (e) { fail(e); }
    };
    const inviteCollection = () => collectionAction(
        (cid) => api.post(`/collections/${encodeURIComponent(cid)}/invite`, {}),
        (r) => {
            const path = textOf(field(plainCopyOf(field(plainCopyOf(r), "data")), "invite_path"), 500);
            setInvitePath(path.startsWith("/") && !path.startsWith("//") ? path : "");
        });
    const leaveCollection = () => collectionAction(
        (cid) => api.post(`/collections/${encodeURIComponent(cid)}/leave`, {}),
        () => { setCollectionDetail(null); setInvitePath(""); load(); });
    const removeCollectionItem = (listingId) => {
        const itemId = idOf(listingId);
        if (!itemId) return;
        collectionAction(
            (cid) => api.delete(`/collections/${encodeURIComponent(cid)}/items/${encodeURIComponent(itemId)}`),
            () => openCollection(field(plainCopyOf(collectionDetail), "id")));
    };
    const removeCollectionMember = (memberId) => {
        const mid = idOf(memberId);
        if (!mid) return;
        collectionAction(
            (cid) => api.delete(`/collections/${encodeURIComponent(cid)}/members/${encodeURIComponent(mid)}`),
            () => openCollection(field(plainCopyOf(collectionDetail), "id")));
    };
    const loadImportReport = async (id) => {
        setError("");
        try {
            const runId = idOf(id);
            if (!runId) return;
            const r = await api.get(`/seller/import-runs/${encodeURIComponent(runId)}/report`);
            const d = plainCopyOf(field(plainCopyOf(r), "data"));
            if (!aliveRef.current) return;
            setImportReport({
                id: runId,
                total: finiteOf(field(d, "total"), 0),
                valid: finiteOf(field(d, "valid"), 0),
                invalid: finiteOf(field(d, "invalid"), 0),
                created: finiteOf(field(d, "created"), 0),
                updated: finiteOf(field(d, "updated"), 0),
                rows: rowsOf(field(d, "rows")).slice(0, 20),
            });
        } catch (e) { fail(e); }
    };
    const cancelScheduledRenew = async (id) => {
        setError("");
        try {
            const renewId = idOf(id);
            if (!renewId) return;
            await api.delete(`/seller/scheduled-renew/${encodeURIComponent(renewId)}`);
            if (aliveRef.current) {
                setScheduledRenews((rows) => rowsOf(rows).map((r) =>
                    (idOf(field(r, "id")) === renewId ? { ...r, status: "cancelled" } : r)));
            }
        } catch (e) { fail(e); }
    };
    const searchPlaces = async () => {
        setError("");
        try {
            const locations = textOf(places, 500).trim();
            if (!locations) { if (aliveRef.current) setPlaceResults([]); return; }
            const r = await api.get("/search/multi-location", { params: { locations, country_code: country } });
            if (aliveRef.current) setPlaceResults(itemsOf(field(plainCopyOf(r), "data")));
        } catch (e) { fail(e); }
    };
    const loadSharePack = async () => {
        setError("");
        try {
            const targetId = idOf(listingId);
            if (!targetId) { if (aliveRef.current) setError(t("اختر إعلانًا أولاً")); return; } // empty-id: no fetch
            const r = await api.get(`/listings/${encodeURIComponent(targetId)}/share-pack`, { params: { country_code: country } });
            if (aliveRef.current) setSharePack(plainCopyOf(field(plainCopyOf(r), "data")));
        } catch (e) { fail(e); }
    };
    const scheduleRenew = async () => {
        setError("");
        try {
            const targetId = idOf(listingId);
            if (!targetId) { if (aliveRef.current) setError(t("اختر إعلانًا أولاً")); return; }
            await api.post("/seller/scheduled-renew", { listing_id: targetId, run_at: new Date(Date.now() + 86400000).toISOString() });
            if (aliveRef.current) setNotice(t("جُدول التجديد"));
            load();
        } catch (e) { fail(e); }
    };
    const loadEntity = async () => {
        setError("");
        try {
            const slug = textOf(entityName, 200).trim().replace(/\s+/g, "-");
            if (!slug) { if (aliveRef.current) setError(t("أدخل اسمًا للبحث")); return; } // empty slug: no fetch
            const kind = "compound";
            const r = await api.get(`/entities/${kind}/${encodeURIComponent(slug)}`, { params: { country_code: country } });
            if (aliveRef.current) setEntity(plainCopyOf(field(plainCopyOf(r), "data")));
            const preset = userId ? await api.get(`/sellers/${encodeURIComponent(userId)}/bundle-preset`, { params: { country_code: country } }).catch(() => null) : null;
            const presetTiers = plainCopyOf(field(plainCopyOf(field(plainCopyOf(preset), "data")), "tiers"));
            if (aliveRef.current && Object.keys(presetTiers).length) {
                setTiers({ 2: textOf(field(presetTiers, "2"), 10), 3: textOf(field(presetTiers, "3"), 10), 5: textOf(field(presetTiers, "5"), 10) });
            }
        } catch (e) { fail(e); }
    };

    return (
        <ScrollView style={s.wrap} contentContainerStyle={s.content}>
            {!!error && <Text accessibilityLiveRegion="polite" style={s.error}>{textOf(error, 500)}</Text>}
            {!!notice && <Text accessibilityLiveRegion="polite" style={s.notice}>{textOf(notice, 1000)}</Text>}
            {inviteCollectionId && !inviteDone ? (
                <View style={[s.section, shadowCard]} testID="collection-invite-banner">
                    <Text style={s.title}>{t("دعوة إلى مجموعة مشتركة")}</Text>
                    <Text style={s.body}>{user
                        ? t("اضغط الانضمام لقبول الدعوة؛ فتح الرابط وحده لا يضيفك إلى المجموعة")
                        : t("سجّل الدخول أولًا ثم افتح رابط الدعوة مرة أخرى للانضمام")}</Text>
                    {user ? (
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("الانضمام إلى المجموعة")}
                            style={s.btn} testID="collection-invite-join"
                            onPress={() => once("collection-invite-join",
                                () => joinCollection(inviteCollectionId, inviteToken))}>
                            <Text style={s.btnText}>{t("الانضمام إلى المجموعة")}</Text>
                        </TouchableOpacity>
                    ) : null}
                </View>
            ) : null}
            {user ? (
                <View style={[s.section, shadowCard]} testID="bulk-import">
                    <Text style={s.title}>{t("استيراد إعلانات جماعي للمعارض")}</Text>
                    <Text style={s.muted}>{t("الصق CSV بعناوين: external_id,title,description,price,category,city — المعاينة قبل النشر، وكل صف يمر ببوابات الإشراف")}</Text>
                    <TextInput accessibilityLabel={t("استيراد إعلانات جماعي للمعارض")} style={s.input} multiline value={csv} onChangeText={(v) => { if (typeof v === "string" && v.length > 500000) setError(t("الملف أكبر من الحد — قسّمه إلى 200 صف في المرة")); setCsv(textOf(v, 500000)); }} />
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("رفع ملف CSV")} style={s.btn} testID="bulk-import-file"
                        onPress={async () => {
                            try {
                                const picked = await DocumentPicker.getDocumentAsync({
                                    type: ["text/csv", "text/comma-separated-values", "text/plain"],
                                    copyToCacheDirectory: true,
                                });
                                const asset = picked && !picked.canceled && picked.assets && picked.assets[0];
                                if (!asset) return;
                                if (asset.size && asset.size > 500000) {
                                    setError(t("الملف أكبر من الحد — قسّمه إلى 200 صف في المرة")); return;
                                }
                                const text = await (await fetch(asset.uri)).text();
                                if (text.length > 500000) {
                                    setError(t("الملف أكبر من الحد — قسّمه إلى 200 صف في المرة")); return;
                                }
                                setCsv(text);
                            } catch (_) { setError(t("تعذر تنفيذ الإجراء")); }
                        }}><Text style={s.btnText}>{t("رفع ملف CSV")}</Text></TouchableOpacity>
                    <Text style={s.muted}>{t("حتى 200 صف في المرة؛ صور الاستيراد روابط HTTPS وتظهر بعد إشراف الإعلان")}</Text>
                    <Text style={s.muted} selectable>{"external_id,title,description,price,category,subcategory,city,district,images"}</Text>
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("معاينة")} style={s.btn} onPress={() => once("bulkPreview", bulkPreview)}><Text style={s.btnText}>{t("معاينة")}</Text></TouchableOpacity>
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تنفيذ الاستيراد")} style={[s.btn, !preview && s.disabled]} disabled={!preview} onPress={() => once("bulkCommit", bulkCommit)}><Text style={s.btnText}>{t("تنفيذ الاستيراد")}</Text></TouchableOpacity>
                    {(Array.isArray(field(plainCopyOf(preview), "rows")) ? field(plainCopyOf(preview), "rows") : [])
                        .filter((r) => r && Array.isArray(r.errors) && r.errors.length).slice(0, 20)
                        .map((r, i) => (
                            <Text key={i} style={s.error}>{textOf(r.external_id, 80)}: {r.errors.join(", ")}</Text>
                        ))}
                    {preview ? <Text style={s.body}>{t("صفوف صالحة")}: {numberTextOf(field(plainCopyOf(preview), "valid"))} / {numberTextOf(field(plainCopyOf(preview), "total"))}{finiteOf(field(plainCopyOf(preview), "invalid"), 0) ? ` — ${t("غير صالحة")}: ${numberTextOf(field(plainCopyOf(preview), "invalid"))}` : ""}</Text> : null}
                </View>
            ) : null}
            <View style={[s.section, shadowCard]} testID="finance-calc">
                <Text style={s.title}>{t("حاسبة تمويل توضيحية")}</Text>
                <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={t("السعر")} style={s.input} keyboardType="numeric"
                    placeholder={t("السعر")} value={textOf(field(plainCopyOf(calc), "price"), 30)}
                    onChangeText={(v) => setCalc((prev) => ({ ...plainCopyOf(prev), price: textOf(v, 30) }))} />
                <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={t("الدفعة الأولى")} style={s.input} keyboardType="numeric"
                    placeholder={t("الدفعة الأولى")} value={textOf(field(plainCopyOf(calc), "down_payment"), 30)}
                    onChangeText={(v) => setCalc((prev) => ({ ...plainCopyOf(prev), down_payment: textOf(v, 30) }))} />
                <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={t("عدد الأشهر")} style={s.input} keyboardType="numeric"
                    placeholder={t("عدد الأشهر")} value={textOf(field(plainCopyOf(calc), "months"), 30)}
                    onChangeText={(v) => setCalc((prev) => ({ ...plainCopyOf(prev), months: textOf(v, 30) }))} />
                <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={t("النسبة السنوية")} style={s.input} keyboardType="numeric"
                    placeholder={t("النسبة السنوية")} value={textOf(field(plainCopyOf(calc), "annual_rate_pct"), 30)}
                    onChangeText={(v) => setCalc((prev) => ({ ...plainCopyOf(prev), annual_rate_pct: textOf(v, 30) }))} />
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("احسب")} style={s.btn} onPress={() => once("runCalc", runCalc)}>
                    <Text style={s.btnText}>{t("احسب")}</Text>
                </TouchableOpacity>
                {calcOut ? (
                    <View>
                        <Text style={s.body}>{t("القسط الشهري التوضيحي")}: {numberTextOf(field(plainCopyOf(calcOut), "monthly_payment"))}</Text>
                        <Text style={s.body}>{t("إجمالي التكلفة التوضيحية")}: {numberTextOf(field(plainCopyOf(calcOut), "total_cost"))}</Text>
                        <Text style={s.muted}>{textOf(field(plainCopyOf(calcOut), "label"), 500)}</Text>
                    </View>
                ) : null}
            </View>

            <View style={[s.section, shadowCard]} testID="price-trend">
                <Text style={s.title}>{t("اتجاهات الأسعار")}</Text>
                {rowsOf(field(plainCopyOf(trend), "series")).map((point, pointIndex) => (
                    <Text key={textOf(field(point, "month"), 50) || `trend-${pointIndex}`} style={s.body}>
                        {textOf(field(point, "month"), 50)}: {field(point, "gated") ? t("بيانات غير كافية بعد") : numberTextOf(field(point, "median_price"))} ({numberTextOf(field(point, "sample_size"))})
                    </Text>
                ))}
                {trend ? <Text style={s.muted}>{textOf(field(plainCopyOf(trend), "label"), 500)}</Text> : null}
            </View>

            {analytics ? (
                <View style={[s.section, shadowCard]} testID="seller-analytics">
                    <Text style={s.title}>{t("تحليلات البائع")}</Text>
                    <Text style={s.body}>
                        {t("انطباعات")}: {numberTextOf(field(plainCopyOf(field(plainCopyOf(analytics), "totals")), "impressions"))} — {t("مشاهدات")}: {numberTextOf(field(plainCopyOf(field(plainCopyOf(analytics), "totals")), "views"))}
                    </Text>
                    <Text style={s.muted}>{textOf(field(plainCopyOf(analytics), "note"), 500)}</Text>
                </View>
            ) : null}

            <View style={[s.section, shadowCard]} testID="collections">
                <Text style={s.title}>{t("مجموعات مشتركة")}</Text>
                {rowsOf(collections).map((c, cIndex) => (
                    <View key={idOf(field(c, "id")) || `collection-${cIndex}`} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <Text style={[s.body, { flex: 1 }]}>{textOf(field(c, "title"), 300)} ({numberTextOf(Array.isArray(field(c, "listings")) ? field(c, "listings").length : 0)})</Text>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("عرض")} style={[s.btn, { paddingHorizontal: 16 }]} testID={`collection-open-${idOf(field(c, "id"))}`}
                            onPress={() => once(`collection-open-${idOf(field(c, "id"))}`, () => openCollection(field(c, "id")))}>
                            <Text style={s.btnText}>{t("عرض")}</Text>
                        </TouchableOpacity>
                    </View>
                ))}
                {collectionDetail ? (
                    <View testID="collection-detail" style={{ gap: 8 }}>
                        <Text style={s.body}>{textOf(field(plainCopyOf(collectionDetail), "title"), 300)} · {numberTextOf(field(plainCopyOf(collectionDetail), "member_count"))}</Text>
                        {rowsOf(field(plainCopyOf(collectionDetail), "listings")).map((l, lIndex) => (
                            <View key={idOf(field(l, "id")) || `collection-item-${lIndex}`} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                                <Text style={[s.body, { flex: 1 }]}>{textOf(field(l, "title"), 300) || idOf(field(l, "id"))}</Text>
                                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إزالة")} style={[s.btn, { paddingHorizontal: 16 }]} testID={`collection-item-remove-${idOf(field(l, "id"))}`}
                                    onPress={() => once(`collection-item-${idOf(field(l, "id"))}`, () => removeCollectionItem(field(l, "id")))}>
                                    <Text style={s.btnText}>{t("إزالة")}</Text>
                                </TouchableOpacity>
                            </View>
                        ))}
                        {field(plainCopyOf(collectionDetail), "is_owner") === true ? (
                            <>
                                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("رابط دعوة")} style={s.btn} testID="collection-invite"
                                    onPress={() => once("collection-invite", inviteCollection)}>
                                    <Text style={s.btnText}>{t("رابط دعوة")}</Text>
                                </TouchableOpacity>
                                {!!invitePath && <Text selectable style={s.body} testID="collection-invite-path">{`${SITE_URL}${invitePath}`}</Text>}
                                {(Array.isArray(field(plainCopyOf(collectionDetail), "member_ids")) ? field(plainCopyOf(collectionDetail), "member_ids") : []).map((mid) => (
                                    <View key={mid} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                                        <Text selectable style={[s.muted, { flex: 1 }]}>{mid}</Text>
                                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إزالة عضو")} style={[s.btn, { paddingHorizontal: 16 }]} testID={`collection-member-remove-${mid}`}
                                            onPress={() => once(`collection-member-${mid}`, () => removeCollectionMember(mid))}>
                                            <Text style={s.btnText}>{t("إزالة عضو")}</Text>
                                        </TouchableOpacity>
                                    </View>
                                ))}
                            </>
                        ) : (
                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("مغادرة المجموعة")} style={s.btn} testID="collection-leave"
                                onPress={() => once("collection-leave", leaveCollection)}>
                                <Text style={s.btnText}>{t("مغادرة المجموعة")}</Text>
                            </TouchableOpacity>
                        )}
                    </View>
                ) : null}
            </View>

            {user ? (
                <View style={[s.section, shadowCard]} testID="import-runs">
                    <Text style={s.title}>{t("استيراد إعلانات جماعي للمعارض")}</Text>
                    {rowsOf(importRuns).length === 0 ? (
                        <Text style={s.muted}>{t("لا توجد بيانات بعد")}</Text>
                    ) : rowsOf(importRuns).map((run, runIndex) => (
                        <View key={idOf(field(run, "id")) || `import-run-${runIndex}`} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <Text style={[s.body, { flex: 1 }]}>
                                {textOf(field(run, "mode"), 40)} · {numberTextOf(field(run, "valid"))}/{numberTextOf(field(run, "total"))}
                                {finiteOf(field(run, "invalid"), 0) ? ` · ${t("غير صالحة")}: ${numberTextOf(field(run, "invalid"))}` : ""}
                                {textOf(field(run, "created_at"), 64) ? ` · ${textOf(field(run, "created_at"), 64).slice(0, 10)}` : ""}
                            </Text>
                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("عرض")} style={[s.btn, { paddingHorizontal: 16 }]} testID={`import-run-open-${idOf(field(run, "id"))}`}
                                onPress={() => once(`import-report-${idOf(field(run, "id"))}`, () => loadImportReport(field(run, "id")))}>
                                <Text style={s.btnText}>{t("عرض")}</Text>
                            </TouchableOpacity>
                        </View>
                    ))}
                    {importReport ? (
                        <View testID="import-run-report" style={{ gap: 4 }}>
                            <Text style={s.body}>{t("صفوف صالحة")}: {numberTextOf(field(plainCopyOf(importReport), "valid"))} / {numberTextOf(field(plainCopyOf(importReport), "total"))} · {t("تم الاستيراد")}: {numberTextOf(field(plainCopyOf(importReport), "created"))} / {numberTextOf(field(plainCopyOf(importReport), "updated"))}</Text>
                            {rowsOf(field(plainCopyOf(importReport), "rows")).filter((r) => Array.isArray(field(r, "errors")) && field(r, "errors").length).map((r, rIndex) => (
                                <Text key={rIndex} style={s.error}>{textOf(field(r, "external_id"), 80)}: {(Array.isArray(field(r, "errors")) ? field(r, "errors") : []).map((e) => textOf(e, 120)).filter(Boolean).slice(0, 5).join(", ")}</Text>
                            ))}
                        </View>
                    ) : null}
                </View>
            ) : null}

            {user ? (
                <View style={[s.section, shadowCard]} testID="scheduled-renews">
                    <Text style={s.title}>{t("أدوات البائع والبحث")}</Text>
                    {rowsOf(scheduledRenews).length === 0 ? (
                        <Text style={s.muted}>{t("لا توجد بيانات بعد")}</Text>
                    ) : rowsOf(scheduledRenews).map((row, rowIndex) => (
                        <View key={idOf(field(row, "id")) || `scheduled-renew-${rowIndex}`} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <Text style={[s.body, { flex: 1 }]}>
                                {textOf(field(row, "title"), 300) || idOf(field(row, "id"))} · {textOf(field(row, "status"), 40)}
                                {textOf(field(row, "run_at"), 64) ? ` · ${textOf(field(row, "run_at"), 64).slice(0, 16).replace("T", " ")}` : ""}
                                {textOf(field(row, "error"), 200) ? ` · ${textOf(field(row, "error"), 200)}` : ""}
                            </Text>
                            {textOf(field(row, "status"), 40) === "scheduled" ? (
                                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إلغاء")} style={[s.btn, { paddingHorizontal: 16 }]} testID={`scheduled-renew-cancel-${idOf(field(row, "id"))}`}
                                    onPress={() => once(`renew-cancel-${idOf(field(row, "id"))}`, () => cancelScheduledRenew(field(row, "id")))}>
                                    <Text style={s.btnText}>{t("إلغاء")}</Text>
                                </TouchableOpacity>
                            ) : null}
                        </View>
                    ))}
                </View>
            ) : null}

            {tradeIns.length ? (
                <View style={[s.section, shadowCard]} testID="trade-ins">
                    <Text style={s.title}>{t("طلبات الاستبدال")}</Text>
                    {rowsOf(tradeIns).map((x, xIndex) => (
                        <Text key={idOf(field(x, "id")) || `trade-${xIndex}`} style={s.body}>{textOf(field(x, "trade_in_title"), 300)}: {numberTextOf(field(x, "estimated_difference"))}</Text>
                    ))}
                </View>
            ) : null}

            {user ? (
                <View style={[s.section, shadowCard]} testID="auto-reply">
                    <Text style={s.title}>{t("رد آلي بموافقتك")}</Text>
                    <TouchableOpacity accessibilityRole="switch" accessibilityState={{ checked: autoReply.enabled }}
                        accessibilityLabel={t("تفعيل الرد الآلي على سؤال التوفر")}
                        onPress={() => setAutoReply((prev) => ({ enabled: !field(plainCopyOf(prev), "enabled"), template: textOf(field(plainCopyOf(prev), "template"), 1000) }))}>
                        <Text style={s.body}>{autoReply.enabled ? "✓ " : ""}{t("تفعيل الرد الآلي على سؤال التوفر")}</Text>
                    </TouchableOpacity>
                    <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={t("رد آلي بموافقتك")} style={s.input} multiline value={textOf(field(plainCopyOf(autoReply), "template"), 1000)}
                        placeholder={t("نعم، {title} ما زال متاحًا بسعر {price} في {city}")}
                        onChangeText={(v) => setAutoReply((prev) => ({ enabled: !!field(plainCopyOf(prev), "enabled"), template: textOf(v, 1000) }))} />
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("حفظ")} style={s.btn} onPress={() => once("saveAutoReply", saveAutoReply)}><Text style={s.btnText}>{t("حفظ")}</Text></TouchableOpacity>
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("معاينة")} style={s.btn} onPress={() => once("previewReply", previewReply)}><Text style={s.btnText}>{t("معاينة")}</Text></TouchableOpacity>
                </View>
            ) : null}

            {user ? (
                <View style={[s.section, shadowCard]} testID="bundle-preset">
                    <Text style={s.title}>{t("خصم حزمة معد مسبقًا")}</Text>
                    {[2, 3, 5].map((n) => (
                        <TextInput placeholderTextColor={palette.textMuted} key={n} accessibilityLabel={`${n}+`} style={s.input} keyboardType="numeric"
                            placeholder={`${n}+ %`} value={textOf(field(plainCopyOf(tiers), String(n)), 10)}
                            onChangeText={(v) => setTiers((prev) => ({ ...plainCopyOf(prev), [n]: textOf(v, 10) }))} />
                    ))}
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("حفظ")} style={s.btn} onPress={() => once("saveTiers", saveTiers)}><Text style={s.btnText}>{t("حفظ")}</Text></TouchableOpacity>
                </View>
            ) : null}

            {user ? (
                <View style={[s.section, shadowCard]} testID="collections-create">
                    <Text style={s.title}>{t("مجموعات مشتركة")}</Text>
                    <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={t("مجموعات مشتركة")} style={s.input} value={collectionTitle}
                        placeholder={t("اسم المجموعة")} onChangeText={(v) => setCollectionTitle(textOf(v, 200))} />
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إنشاء")} style={s.btn} onPress={() => once("createCollection", createCollection)}><Text style={s.btnText}>{t("إنشاء")}</Text></TouchableOpacity>
                </View>
            ) : null}

            <View style={[s.section, shadowCard]} testID="multi-location">
                <Text style={s.title}>{t("أدوات البائع والبحث")}</Text>
                <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={t("ابحث عن مدينة...")} style={s.input} value={places}
                    placeholder={t("ابحث عن مدينة...")} onChangeText={(v) => setPlaces(textOf(v, 500))} />
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("بحث")} style={s.btn} onPress={() => once("searchPlaces", searchPlaces)}><Text style={s.btnText}>{t("بحث")}</Text></TouchableOpacity>
                {rowsOf(placeResults).map((i, iIndex) => <Text key={idOf(field(i, "id")) || `place-${iIndex}`} style={s.body}>{textOf(field(i, "title"), 300)}</Text>)}
                <MyListingPickerMobile value={listingId} onChange={(v) => setListingId(idOf(v))} countryCode={country} />
                <TouchableOpacity accessibilityRole="button" accessibilityLabel="QR" style={s.btn} onPress={() => once("loadSharePack", loadSharePack)}><Text style={s.btnText}>QR</Text></TouchableOpacity>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("جدولة تجديد غدًا")} style={s.btn} onPress={() => once("scheduleRenew", scheduleRenew)}><Text style={s.btnText}>{t("جدولة تجديد غدًا")}</Text></TouchableOpacity>
                {sharePack ? <Text style={s.body}>{textOf(field(plainCopyOf(sharePack), "qr_payload"), 2000)}</Text> : null}
                <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={t("اسم المعرض أو الوكالة")} placeholder={t("اسم المعرض أو الوكالة")} style={s.input} value={entityName} onChangeText={(v) => setEntityName(textOf(v, 200))} />
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("عرض")} style={s.btn} onPress={() => once("loadEntity", loadEntity)}><Text style={s.btnText}>{t("عرض")}</Text></TouchableOpacity>
                {entity ? <Text style={s.body}>{textOf(field(plainCopyOf(entity), "name"), 300)}: {numberTextOf(field(plainCopyOf(field(plainCopyOf(entity), "capsule")), "listing_count"))}</Text> : null}
                {rowsOf(collections).map((c, cIndex) => (
                    <TouchableOpacity key={idOf(field(c, "id")) || `join-${cIndex}`} accessibilityRole="button" accessibilityLabel={textOf(field(c, "title"), 300)} accessibilityState={{ disabled: !idOf(field(c, "id")) }} disabled={!idOf(field(c, "id"))} style={s.btn} onPress={() => once(`join-${idOf(field(c, "id"))}`, () => joinCollection(field(c, "id")))}>
                        <Text style={s.btnText}>{textOf(field(c, "title"), 300)}</Text>
                    </TouchableOpacity>
                ))}
            </View>
        </ScrollView>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    wrap: { flex: 1, backgroundColor: palette.bg },
    content: { padding: 16, gap: 12, paddingBottom: 40 },
    section: { backgroundColor: palette.surface, borderRadius: 20, padding: 16, gap: 8 },
    title: { fontSize: 16, fontWeight: "800", color: palette.text },
    body: { fontSize: 14, color: palette.text },
    muted: { fontSize: 12, color: palette.textMuted },
    error: { fontSize: 14, color: palette.danger },
    notice: { fontSize: 14, color: palette.success },
    disabled: { opacity: 0.5 },
    input: { minHeight: 44, justifyContent: "center",
        borderWidth: 1, borderColor: palette.border, borderRadius: 12,
        paddingHorizontal: 12, paddingVertical: 10, color: palette.text,
    },
    btn: { minHeight: 44, justifyContent: "center", backgroundColor: palette.primary, borderRadius: 12, paddingVertical: 12, alignItems: "center" },
    btnText: { color: palette.onPrimary, fontWeight: "800" },
});
