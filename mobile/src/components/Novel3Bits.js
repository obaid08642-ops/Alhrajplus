// Novel completion hub (mobile mirror of web Novel3Bits):
// swap chains, moving mode, trust circle, possession renewal,
// smart season, chat guardian, no-fee jobs, waitlist, intent
// inbox, car timeline, deal stories, unit groups.
// No payments/escrow/shipping — meet in public.
import { useCallback, useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
    View, Text, TouchableOpacity, StyleSheet, TextInput, } from "react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
import { toLatinDigits } from "../latinDigits";
import MyListingPickerMobile from "./MyListingPickerMobile";
import ReportDialogMobile from "./ReportDialogMobile";
import { useNavigation } from "@react-navigation/native";
import { useThemeMode } from "../ThemeContext";
import { Select } from "./ui/primitives";

// Local (not UTC) today as YYYY-MM-DD: toISOString() is UTC, so in
// UTC+2/+3 markets an odometer entry added after local midnight was
// dated the previous day.
function localToday() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}


// Malformed props/contexts/rows (throwing getters, null, huge or
// wrong-typed values) must degrade per-field, never crash a screen;
// callbacks/api/navigation/alerts are best-effort, lists bounded.
const safeGet = (o, k) => { try { return o == null ? undefined : o[k]; } catch { return undefined; } };
const safeIsArray = (v) => { try { return Array.isArray(v); } catch { return false; } };
const recOf = (v) => { try { return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; } };
const strOf = (v, max = 500) => (typeof v === "string" ? v.slice(0, max)
    : (typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : ""));
const idOf = (v) => strOf(v, 128) || "0";
const numOf = (v) => {
    const n = typeof v === "number" ? v
        : (typeof v === "string" && v.trim() ? Number(toLatinDigits(v)) : NaN);
    return Number.isFinite(n) ? n : null;
};
const clampOf = (v, lo, hi, fallback = null) => {
    const n = numOf(v);
    return n == null ? fallback : Math.min(hi, Math.max(lo, n));
};
const listOf = (v, scan = 200, show = 50) => {
    if (!safeIsArray(v)) return [];
    let len = 0;
    try { len = Math.min(v.length, scan); } catch { return []; }
    const out = [];
    for (let i = 0; i < len && out.length < show; i++) {
        let x; try { x = v[i]; } catch { continue; }
        out.push(x);
    }
    return out;
};
const callOf = (fn, ...args) => {
    try { return typeof fn === "function" ? fn(...args) : undefined; }
    catch { return undefined; }
};
const callbackOf = (fn, owner, ...args) => {
    try {
        if (typeof fn !== "function") return false;
        const r = fn.call(owner, ...args);
        if (r && typeof r.catch === "function") r.catch(() => {});
        return true;
    } catch { return false; }
};
const hookI18n = () => {
    try { return recOf(useI18n()); } catch { return {}; }
};
const makeTr = (i18n) => (key, max = 500) => {
    const k = strOf(key, max);
    try {
        const fn = safeGet(i18n, "t");
        const r = typeof fn === "function" ? fn.call(i18n, k) : k;
        return typeof r === "string" && r ? r.slice(0, max) : k;
    } catch { return k; }
};
const alertOf = (msg, msg2) => (msg2 === undefined
    ? showFeedback(strOf(msg, 1000))
    : showFeedback(strOf(msg, 200), strOf(msg2, 1000)));
const reqOf = (method, ...args) => {
    try {
        const fn = safeGet(api, method);
        if (typeof fn !== "function") return Promise.reject(new Error(method));
        return Promise.resolve(fn.call(api, ...args));
    } catch (e) { return Promise.reject(e); }
};
const detailOf = (e) => strOf(safeGet(safeGet(safeGet(e, "response"), "data"), "detail"), 500);
const dateOf = (v, dateOnly = false) => {
    try {
        if (typeof v !== "string" && typeof v !== "number") return "";
        const d = new Date(typeof v === "string" ? v.slice(0, 128) : v);
        if (!Number.isFinite(d.getTime())) return "";
        const r = dateOnly ? d.toLocaleDateString() : d.toLocaleString();
        return typeof r === "string" ? r.slice(0, 64) : "";
    } catch { return ""; }
};
const spreadOf = (v) => {
    const src = recOf(v); const out = {};
    let keys = [];
    try { keys = Object.keys(src).slice(0, 200); } catch { return out; }
    for (const k of keys) {
        try {
            Object.defineProperty(out, k, {
                value: safeGet(src, k), enumerable: true,
                writable: true, configurable: true });
        } catch { /* skip hostile key */ }
    }
    return out;
};
const boundedSetter = (setter, max) => (v) => {
    try { setter(strOf(v, max)); } catch { /* best-effort */ }
};
const safeSet = (setter, v) => { try { setter(v); } catch { /* best-effort */ } };
const navOf = (navigation, method, ...args) =>
    callbackOf(safeGet(navigation, method), navigation, ...args);
const moneyOf = (v) => {
    const n = clampOf(v, -1000000000000, 1000000000000);
    return n == null ? "" : n.toLocaleString();
};


const errOf = (detail, fallback) => {
    try {
        const r = formatApiError(detail);
        return typeof r === "string" && r ? r.slice(0, 500) : fallback;
    } catch { return fallback; }
};

const busyGuard = (ref) => {
    try {
        if (ref.current) return false;
        ref.current = true;
        return true;
    } catch { return true; }
};
const busyDone = (ref) => { try { ref.current = false; } catch { /* noop */ } };
const rowsOf = (v, scan, show, clean) =>
    listOf(v, scan, show).map(clean).filter(Boolean);
const jsonOf = (v) => {
    try {
        const r = JSON.stringify(v, null, 1);
        return typeof r === "string" ? r.slice(0, 20000) : "";
    } catch { return ""; }
};
const hookNav = () => {
    try { return recOf(useNavigation()); } catch { return {}; }
};

export function Novel3Hub(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const pr = recOf(props);
    const user = safeGet(pr, "user");
    const tr = makeTr(hookI18n());
    const t = tr;
    const navigation = hookNav();
    const [listingIdRaw, setListingIdRaw] = useState("");
    const [outRaw, setOutRaw] = useState(null);
    const [seasonRaw, setSeasonRaw] = useState(null);
    const [renewalsRaw, setRenewalsRaw] = useState([]);
    const [guardTextRaw, setGuardTextRaw] = useState("");
    const [guardRaw, setGuardRaw] = useState(null);
    const [guardReportOpen, setGuardReportOpen] = useState(false);
    const [holdRaw, setHoldRaw] = useState(0);
    const [otherIdRaw, setOtherIdRaw] = useState("");
    const [waitCatRaw, setWaitCatRaw] = useState("");
    const [waitCatsRaw, setWaitCatsRaw] = useState([]);
    useEffect(() => {
        let cancelled = false;
        reqOf("get", "/meta/categories", { params: { view: "summary" } })
            .then((res) => {
                if (cancelled) return;
                const data = safeGet(res, "data");
                const items = Array.isArray(safeGet(data, "items"))
                    ? safeGet(data, "items") : Array.isArray(data) ? data : [];
                const seen = new Set(); const out = [];
                for (const c of items.slice(0, 60)) {
                    const rec = recOf(c);
                    const key = strOf(safeGet(rec, "key"), 64).trim();
                    const label = strOf(safeGet(rec, "name_ar"), 100).trim()
                        || strOf(safeGet(rec, "name"), 100).trim() || key;
                    if (!key || key === "all" || seen.has(key)) continue;
                    seen.add(key); out.push({ key, label });
                }
                safeSet(setWaitCatsRaw, out);
            }).catch(() => { if (!cancelled) safeSet(setWaitCatsRaw, []); });
        return () => { cancelled = true; };
    }, []);
    const waitCats = Array.isArray(waitCatsRaw) ? waitCatsRaw : [];
    const [waitPriceRaw, setWaitPriceRaw] = useState("");
    const [waitIdRaw, setWaitIdRaw] = useState("");
    const [deadlineRaw, setDeadlineRaw] = useState("");
    const [discountRaw, setDiscountRaw] = useState("");
    const [hoursRaw, setHoursRaw] = useState("24");
    const [kmRaw, setKmRaw] = useState("");
    const [dealIdRaw, setDealIdRaw] = useState("");
    const listingId = strOf(listingIdRaw, 128);
    const setListingId = boundedSetter(setListingIdRaw, 128);
    const out = outRaw && typeof outRaw === "object" ? outRaw : null;
    const setOut = (v) => safeSet(setOutRaw, v);
    const season = seasonRaw && typeof seasonRaw === "object"
        && !safeIsArray(seasonRaw) ? seasonRaw : null;
    const setSeason = (v) => safeSet(setSeasonRaw, v);
    const setRenewals = (v) => safeSet(setRenewalsRaw, v);
    const guardText = strOf(guardTextRaw, 5000);
    const setGuardText = boundedSetter(setGuardTextRaw, 5000);
    const guard = guardRaw && typeof guardRaw === "object"
        && !safeIsArray(guardRaw) ? guardRaw : null;
    const setGuard = (v) => safeSet(setGuardRaw, v);
    const hold = clampOf(holdRaw, 0, 3600, 0);
    const setHold = (v) => safeSet(setHoldRaw, clampOf(v, 0, 3600, 0));
    const otherId = strOf(otherIdRaw, 128);
    const setOtherId = boundedSetter(setOtherIdRaw, 128);
    const waitCat = strOf(waitCatRaw, 128);
    const setWaitCat = boundedSetter(setWaitCatRaw, 128);
    const waitPrice = strOf(waitPriceRaw, 32);
    const setWaitPrice = boundedSetter(setWaitPriceRaw, 32);
    const waitId = strOf(waitIdRaw, 128);
    const setWaitId = boundedSetter(setWaitIdRaw, 128);
    const deadline = strOf(deadlineRaw, 64);
    const setDeadline = boundedSetter(setDeadlineRaw, 64);
    const discount = strOf(discountRaw, 32);
    const setDiscount = boundedSetter(setDiscountRaw, 32);
    const hours = strOf(hoursRaw, 16);
    const setHours = boundedSetter(setHoursRaw, 16);
    const km = strOf(kmRaw, 32);
    const setKm = boundedSetter(setKmRaw, 32);
    const dealId = strOf(dealIdRaw, 128);
    const setDealId = boundedSetter(setDealIdRaw, 128);
    const busyRef = useRef({});
    const once = (key, fn) => async () => {
        const bag = busyRef.current instanceof Map
            ? busyRef.current : new Map();
        busyRef.current = bag;
        if (bag.get(key)) return;
        bag.set(key, true);
        try { await fn(); } catch { /* best-effort */ }
        finally { bag.set(key, false); }
    };
    const fail = useCallback((e) => alertOf(
        errOf(detailOf(e), t("تعذر تنفيذ الإجراء"))),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        []);
    useEffect(() => {
        if (!user) return;
        reqOf("get", "/market/season")
            .then((res) => {
                const d = safeGet(res, "data");
                setSeason(d && typeof d === "object" && !safeIsArray(d)
                    ? d : null);
            }).catch(() => {});
        reqOf("get", "/users/me/possession-renewals")
            .then((res) => setRenewals(
                safeGet(safeGet(res, "data"), "items")))
            .catch(() => setRenewals([]));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user]);
    useEffect(() => {
        if (!hold) return undefined;
        const timer = setInterval(
            () => safeSet(setHoldRaw, (h) => Math.max(0,
                clampOf(h, 0, 3600, 0) - 1)), 1000);
        return () => clearInterval(timer);
    }, [hold > 0]); // eslint-disable-line react-hooks/exhaustive-deps
    const titleText = t("أدوات الجدية والثقة");
    const mainTitleText = t("أدوات الجدية والثقة");
    const guestText = t("سجّل دخولك لاستخدام هذه الأدوات");
    if (!user) {
        // Keep the hub testID in the guest state (Novel2Hub renders its
        // hub for guests too): without it the guest deep link
        // adjacent?tab=novel3 landed on an unidentifiable text node and
        // flow 32 could never see novel3-hub.
        return (
            <View testID="novel3-hub">
                <View style={s.card}>
                    <Text style={s.cardTitle} accessibilityRole="header"
                        accessibilityLabel={titleText}>{titleText}</Text>
                    <Text style={s.body} testID="novel3-guest"
                        accessibilityRole="text"
                        accessibilityLabel={guestText}>
                        {guestText}</Text>
                </View>
            </View>
        );
    }
    const lid = listingId.trim();
    const show = (key, makeReq) => once(key, async () => {
        try {
            const res = await makeReq();
            const d = safeGet(res, "data");
            setOut(d && typeof d === "object" ? d : null);
        } catch (e) { try { fail(e); } catch { /* noop */ } }
    });
    const enc = encodeURIComponent;
    const tools = [
        ["سلاسل مقايضة ثلاثية", show("swap", () => reqOf("get", // i18n-data: t() key
            "/barter/swap-chains", { params: { listing_id: lid } })), lid],
        ["وضع المغادرة والنقل", show("moving", () => reqOf("get", // i18n-data: t() key
            `/listings/${enc(lid)}/moving-mode`)), lid],
        ["دائرة الثقة", show("circle", () => reqOf("get", // i18n-data: t() key
            `/listings/${enc(lid)}/trust-circle`)), lid],
        ["لماذا نحذّرك؟", show("warn", () => reqOf("get", // i18n-data: t() key
            `/listings/${enc(lid)}/why-we-warn`)), lid],
        ["وظيفة بلا رسوم أبدًا", show("nofee", () => reqOf("get", // i18n-data: t() key
            `/listings/${enc(lid)}/no-fee-job`)), lid],
        ["خط زمني العداد", show("timeline", () => reqOf("get", // i18n-data: t() key
            `/listings/${enc(lid)}/car-timeline`)), lid],
        ["ترجمة الإعلان", show("translate", () => reqOf("post", // i18n-data: t() key
            `/listings/${enc(lid)}/translate`, { target_lang: "en" })), lid],
        ["تجديد الحيازة الدوري", show("renewals", () => reqOf("get", // i18n-data: t() key
            "/users/me/possession-renewals")), true],
        ["صندوق وارد مصنّف بالنية", show("intents", () => reqOf("get", // i18n-data: t() key
            "/inbox/intents")), true],
        ["قصص صفقات موثقة", show("stories", () => reqOf("get", // i18n-data: t() key
            "/deal-stories")), true],
        ["وحدة واحدة بطاقة واحدة", show("units", () => reqOf("get", // i18n-data: t() key
            "/real-estate/unit-groups")), true],
    ];
    const seasonLabel = strOf(safeGet(season, "label_ar"), 300);
    const seasonCats = listOf(safeGet(season, "categories"), 200, 20)
        .map((c) => strOf(c, 128)).filter(Boolean).join(" · ");
    const seasonTemplates = listOf(safeGet(season, "templates"), 200, 20)
        .map((c) => strOf(c, 200)).filter(Boolean).join(" · ");
    const seasonLine = seasonLabel
        ? t("موسم ذكي") + ": " + t(seasonLabel)
            + (seasonCats ? " · " + seasonCats : "") : "";
    const templatesLine = seasonTemplates
        ? t("قوالب الموسم") + ": " + seasonTemplates : "";
    const renewals = rowsOf(renewalsRaw, 200, 20, (r) => {
        const id = strOf(safeGet(r, "listing_id"), 128);
        if (!id) return null;
        return { listing_id: id,
            title: strOf(safeGet(r, "title"), 300) || id };
    });
    const renewalLabel = t("إعادة تحدي الحيازة");
    const renewalText = t("إعادة تحدي الحيازة");
    const bodyText = t("لا مدفوعات ولا حجز أموال عندنا — قابل في مكان عام وافحص وادفع بنفسك");
    const idLabel = t("معرّف الإعلان");
    const outText = out ? jsonOf(out) : "";
    const guardTitle = t("حارس المحادثة");
    const guardPlaceholder = t("الصق رسالة للتحقق منها قبل الإرسال");
    const guardCheckLabel = t("تحقق قبل الإرسال");
    const guardPatterns = rowsOf(safeGet(guard, "patterns"), 200, 20, (pt) => {
        const code = strOf(safeGet(pt, "code"), 128);
        const warning = strOf(safeGet(pt, "warning_ar"), 500);
        return code || warning ? { code: code || warning, warning_ar: warning } : null;
    });
    const guardRisk = safeGet(guard, "risk") === true;
    const reportLabel = t("إبلاغ");
    const continueLabel = t("أفهم، أكمل");
    const guardSafeText = t("لا نمط احتيال معروف في هذه الرسالة");
    const guardCheck = once("guard-check", async () => {
        try {
            const res = await reqOf("post", "/chat/guardian/check",
                { text: guardText });
            const d = safeGet(res, "data");
            const clean = d && typeof d === "object" && !safeIsArray(d)
                ? d : null;
            setGuard(clean);
            if (safeGet(clean, "risk")) {
                setHold(clampOf(safeGet(clean, "hold_seconds"), 0, 3600, 10));
            }
        } catch (e) { try { fail(e); } catch { /* noop */ } }
    });
    const guardAct = (action) => {
        // Report is a REAL user report, never a guardian re-check;
        // the pasted text is not cleared.
        if (action === "report") return () => setGuardReportOpen(true);
        return once("guard-" + action, async () => {
            try {
                await reqOf("post", "/chat/guardian/check",
                    { text: guardText, action });
                setGuard(null);
            } catch (e) { try { fail(e); } catch { /* noop */ } }
        });
    };
    const agreementTitle = t("ملخص اتفاق قبل اللقاء");
    const otherLabel = t("معرّف المستخدم");
    const otherTrim = otherId.trim();
    const agreementTools = [
        ["ملخص اتفاق قبل اللقاء", show("agreement", () => reqOf("get", // i18n-data: t()/tr() key or canonical copy
            "/chat/agreement-summary",
            { params: { other_user_id: otherTrim,
                        listing_id: lid || undefined } }))],
        ["تأكيد", show("agreement-confirm", () => reqOf("post", // i18n-data: t()/tr() key or canonical copy
            "/chat/agreement-summary/confirm",
            { other_user_id: otherTrim,
              listing_id: lid || null }))],
        ["أوصي بهذا المستخدم", show("vouch", () => reqOf("post", // i18n-data: t()/tr() key or canonical copy
            "/trust-circle/vouch",
            { user_id: otherTrim }))],
        ["إلغاء التوصية", show("unvouch", () => reqOf("delete", // i18n-data: t()/tr() key or canonical copy
            `/trust-circle/vouch/${enc(otherTrim)}`))],
    ];
    const waitTitle = t("قائمة انتظار السلعة النادرة");
    const waitCatLabel = t("الفئة");
    const waitPriceLabel = t("سقف السعر");
    const waitIdLabel = t("معرّف قائمة الانتظار");
    const waitJoinLabel = t("سجّل انتظاري");
    const waitListLabel = t("قائمة الانتظار");
    const waitDemandLabel = t("الطلب قبل النشر");
    const waitLeaveLabel = t("مغادرة قائمة الانتظار");
    const cleanWaitPrice = clampOf(waitPrice, 0, 1000000000000);
    const waitJoin = show("wait-join", () => reqOf("post", "/waitlist",
        { category: waitCat.trim(), max_price: cleanWaitPrice }));
    const waitList = show("wait-list", () => reqOf("get", "/waitlist"));
    const waitDemand = show("wait-demand", () => reqOf("get",
        "/waitlist/demand", { params: { category: waitCat.trim() } }));
    const waitLeave = show("wait-leave", () => reqOf("delete",
        `/waitlist/${enc(waitId.trim())}`));
    const actionsTitle = t("إجراءات على إعلاني");
    const deadlineLabel = t("الموعد النهائي");
    const discountLabel = t("أقصى خصم");
    const hoursLabel = t("عدد الساعات");
    const kmLabel = t("قراءة العداد");
    const dealLabel = t("معرّف الصفقة");
    const cleanDiscount = clampOf(discount, 0, 100);
    const cleanHours = clampOf(hours, 1, 720, 24);
    const cleanKm = clampOf(km, 0, 2000000);
    const actionTools = [
        ["تفعيل وضع المغادرة", show("moving-on", () => reqOf("put", // i18n-data: t()/tr() key or canonical copy
            `/listings/${enc(lid)}/moving-mode`,
            { deadline, max_discount_pct: cleanDiscount })),
         lid && deadline && cleanDiscount != null],
        ["إيقاف وضع المغادرة", show("moving-off", () => reqOf("delete", // i18n-data: t()/tr() key or canonical copy
            `/listings/${enc(lid)}/moving-mode`)), lid],
        ["عرض خاص للمتابعين", show("follower-offer", () => reqOf("post", // i18n-data: t()/tr() key or canonical copy
            `/listings/${enc(lid)}/follower-offer`,
            { discount_pct: cleanDiscount, hours: cleanHours })),
         lid && cleanDiscount != null],
        ["إضافة قراءة عداد", show("odometer", () => reqOf("put", // i18n-data: t()/tr() key or canonical copy
            `/listings/${enc(lid)}/car-timeline`,
            { entries: [{
                date: localToday(), odometer_km: cleanKm }] })),
         lid && cleanKm != null],
        ["نشر قصة الصفقة", show("deal-story", () => reqOf("post", // i18n-data: t()/tr() key or canonical copy
            `/deal-confirmations/${enc(dealId.trim())}/story`,
            { note: "", consent_public: true })),
         dealId.trim()],
    ];
    const renewalPress = (id) => () =>
        navOf(navigation, "navigate", "ListingDetail", { id });
    return (
        <View testID="novel3-hub">
            <View style={s.card}>
                <Text style={s.cardTitle} accessibilityRole="header"
                    accessibilityLabel={mainTitleText}>{mainTitleText}</Text>
                <Text style={s.body} accessibilityRole="text"
                    accessibilityLabel={bodyText}>
                    {bodyText}
                </Text>
                {seasonLine ? (
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={seasonLine}>
                        {seasonLine}
                    </Text>
                ) : null}
                {templatesLine ? (
                    <Text style={s.body} testID="season-templates"
                        accessibilityRole="text"
                        accessibilityLabel={templatesLine}>
                        {templatesLine}
                    </Text>
                ) : null}
                {renewals.map((r) => (
                    <TouchableOpacity key={r.listing_id}
                        testID={`possession-renewal-${r.listing_id}`}
                        accessibilityRole="button"
                        accessibilityLabel={renewalLabel}
                        accessibilityState={{ disabled: false }}
                        style={s.btn}
                        onPress={renewalPress(r.listing_id)}>
                        <Text style={s.btnText} accessibilityRole="text"
                            accessibilityLabel={r.title}>
                            {renewalText}: {r.title}
                        </Text>
                    </TouchableOpacity>
                ))}
                <MyListingPickerMobile value={listingId} onChange={setListingId} />
                <View style={s.actionsRow}>
                    {tools.map(([label, onPress, enabled]) => (
                        <TouchableOpacity key={label}
                            disabled={!enabled} onPress={onPress}
                            accessibilityRole="button"
                            accessibilityLabel={t(strOf(label, 300))}
                            accessibilityState={{ disabled: !enabled }}
                            style={[s.btn, !enabled && s.disabled]}>
                            <Text style={s.btnText} accessibilityRole="text"
                                accessibilityLabel={t(strOf(label, 300))}>{t(strOf(label, 300))}</Text>
                        </TouchableOpacity>
                    ))}
                </View>
                {outText ? (
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={outText.slice(0, 500)}>
                        {outText}
                    </Text>
                ) : null}
            </View>
            <View style={s.card}>
                <Text style={s.cardTitle} accessibilityRole="header"
                    accessibilityLabel={guardTitle}>{guardTitle}</Text>
                <TextInput placeholderTextColor={palette.textMuted} style={s.input} value={guardText}
                    onChangeText={setGuardText} multiline
                    accessibilityLabel={guardPlaceholder}
                    placeholder={guardPlaceholder} />
                <TouchableOpacity style={s.primaryBtn}
                    disabled={!guardText.trim()}
                    accessibilityRole="button"
                    accessibilityLabel={guardCheckLabel}
                    accessibilityState={{ disabled: !guardText.trim() }}
                    onPress={guardCheck}>
                    <Text style={s.primaryBtnText} accessibilityRole="text"
                        accessibilityLabel={guardCheckLabel}>
                        {guardCheckLabel}
                    </Text>
                </TouchableOpacity>
                {guardRisk ? (
                    <View>
                        {guardPatterns.map((p) => (
                            <Text key={p.code} style={s.warn}
                                accessibilityRole="alert"
                                accessibilityLabel={p.warning_ar}>
                                {t(p.warning_ar)}
                            </Text>
                        ))}
                        <TextInput placeholderTextColor={palette.textMuted} style={s.input} value={otherId}
                            onChangeText={setOtherId}
                            accessibilityLabel={otherLabel}
                            placeholder={otherLabel} />
                        <View style={s.actionsRow}>
                            <TouchableOpacity style={s.btn}
                                accessibilityRole="button"
                                accessibilityLabel={reportLabel}
                                accessibilityState={{ disabled: false }}
                                onPress={guardAct("report")}>
                                <Text style={s.btnText} accessibilityRole="text"
                                    accessibilityLabel={reportLabel}>{reportLabel}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                                style={[s.btn, hold > 0 && s.disabled]}
                                disabled={hold > 0}
                                accessibilityRole="button"
                                accessibilityLabel={continueLabel}
                                accessibilityState={{ disabled: hold > 0 }}
                                onPress={guardAct("i_understand_continue")}>
                                <Text style={s.btnText} accessibilityRole="text"
                                    accessibilityLabel={continueLabel}>
                                    {continueLabel}
                                    {hold > 0 ? ` (${hold})` : ""}
                                </Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                ) : null}
                {guard && !guardRisk ? (
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={guardSafeText}>
                        {guardSafeText}
                    </Text>
                ) : null}
                <ReportDialogMobile visible={guardReportOpen}
                    title={t("الإبلاغ عن المستخدم")} initialReason="scam"
                    onClose={() => setGuardReportOpen(false)}
                    onSubmit={async (reason, details) => {
                        const targetId = otherId.trim();
                        if (!targetId) {
                            try { showFeedback(t("خطأ"), otherLabel); } catch { /* noop */ }
                            throw new Error("target_user_required");
                        }
                        const codes = guardPatterns.map((pat) => pat.code)
                            .filter(Boolean).join(",");
                        try {
                            await reqOf("post", "/reports", {
                                target_type: "user", target_id: targetId, reason,
                                details: [details, codes ? `guardian:${codes}` : ""]
                                    .filter(Boolean).join(" ").slice(0, 1000),
                            });
                            try { showFeedback(t("تم استلام بلاغك")); } catch { /* noop */ }
                            setGuard(null);
                        } catch (e) {
                            try { fail(e); } catch { /* noop */ }
                            throw e;
                        }
                    }} />
            </View>
            <View style={s.card}>
                <Text style={s.cardTitle} accessibilityRole="header"
                    accessibilityLabel={agreementTitle}>{agreementTitle}</Text>
                <TextInput placeholderTextColor={palette.textMuted} style={s.input} value={otherId}
                    onChangeText={setOtherId}
                    accessibilityLabel={otherLabel}
                    placeholder={otherLabel} />
                <View style={s.actionsRow}>
                    {agreementTools.map(([label, onPress]) => (
                        <TouchableOpacity key={label}
                            disabled={!otherTrim} onPress={onPress}
                            accessibilityRole="button"
                            accessibilityLabel={t(strOf(label, 300))}
                            accessibilityState={{ disabled: !otherTrim }}
                            style={[s.btn, !otherTrim && s.disabled]}>
                            <Text style={s.btnText} accessibilityRole="text"
                                accessibilityLabel={t(strOf(label, 300))}>{t(strOf(label, 300))}</Text>
                        </TouchableOpacity>
                    ))}
                </View>
            </View>
            <View style={s.card}>
                <Text style={s.cardTitle} accessibilityRole="header"
                    accessibilityLabel={waitTitle}>{waitTitle}</Text>
                <Select label={waitCatLabel} placeholder={t("اختر الفئة")}
                    options={waitCats} selectedKey={waitCat}
                    valueLabel={(waitCats.find((c) => c.key === waitCat) || {}).label || waitCat}
                    onChange={(o) => setWaitCat(o.key)} />
                <TextInput placeholderTextColor={palette.textMuted} style={s.input} value={waitPrice}
                    onChangeText={setWaitPrice} keyboardType="numeric"
                    accessibilityLabel={waitPriceLabel}
                    placeholder={waitPriceLabel} />
                <TextInput placeholderTextColor={palette.textMuted} style={s.input} value={waitId}
                    onChangeText={setWaitId}
                    accessibilityLabel={waitIdLabel}
                    placeholder={waitIdLabel} />
                <View style={s.actionsRow}>
                    <TouchableOpacity
                        disabled={!waitCat.trim() || cleanWaitPrice == null}
                        accessibilityRole="button"
                        accessibilityLabel={waitJoinLabel}
                        accessibilityState={{
                            disabled: !waitCat.trim() || cleanWaitPrice == null }}
                        onPress={waitJoin}
                        style={[s.primaryBtn,
                                (!waitCat.trim() || cleanWaitPrice == null)
                                && s.disabled]}>
                        <Text style={s.primaryBtnText} accessibilityRole="text"
                            accessibilityLabel={waitJoinLabel}>
                            {waitJoinLabel}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                        accessibilityRole="button"
                        accessibilityLabel={waitListLabel}
                        accessibilityState={{ disabled: false }}
                        onPress={waitList}
                        style={s.btn}>
                        <Text style={s.btnText} accessibilityRole="text"
                            accessibilityLabel={waitListLabel}>{waitListLabel}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity disabled={!waitCat.trim()}
                        accessibilityRole="button"
                        accessibilityLabel={waitDemandLabel}
                        accessibilityState={{ disabled: !waitCat.trim() }}
                        onPress={waitDemand}
                        style={[s.btn, !waitCat.trim() && s.disabled]}>
                        <Text style={s.btnText} accessibilityRole="text"
                            accessibilityLabel={waitDemandLabel}>{waitDemandLabel}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity disabled={!waitId.trim()}
                        accessibilityRole="button"
                        accessibilityLabel={waitLeaveLabel}
                        accessibilityState={{ disabled: !waitId.trim() }}
                        onPress={waitLeave}
                        style={[s.btn, !waitId.trim() && s.disabled]}>
                        <Text style={s.btnText} accessibilityRole="text"
                            accessibilityLabel={waitLeaveLabel}>
                            {waitLeaveLabel}</Text>
                    </TouchableOpacity>
                </View>
            </View>
            <View style={s.card}>
                <Text style={s.cardTitle} accessibilityRole="header"
                    accessibilityLabel={actionsTitle}>{actionsTitle}</Text>
                <TextInput placeholderTextColor={palette.textMuted} style={s.input} value={deadline}
                    onChangeText={setDeadline}
                    accessibilityLabel={deadlineLabel}
                    placeholder={deadlineLabel} />
                <TextInput placeholderTextColor={palette.textMuted} style={s.input} value={discount}
                    onChangeText={setDiscount} keyboardType="numeric"
                    accessibilityLabel={discountLabel}
                    placeholder={discountLabel} />
                <TextInput placeholderTextColor={palette.textMuted} style={s.input} value={hours}
                    onChangeText={setHours} keyboardType="numeric"
                    accessibilityLabel={hoursLabel}
                    placeholder={hoursLabel} />
                <TextInput placeholderTextColor={palette.textMuted} style={s.input} value={km}
                    onChangeText={setKm} keyboardType="numeric"
                    accessibilityLabel={kmLabel}
                    placeholder={kmLabel} />
                <TextInput placeholderTextColor={palette.textMuted} style={s.input} value={dealId}
                    onChangeText={setDealId}
                    accessibilityLabel={dealLabel}
                    placeholder={dealLabel} />
                <View style={s.actionsRow}>
                    {actionTools.map(([label, onPress, enabled]) => (
                        <TouchableOpacity key={label}
                            disabled={!enabled} onPress={onPress}
                            accessibilityRole="button"
                            accessibilityLabel={t(strOf(label, 300))}
                            accessibilityState={{ disabled: !enabled }}
                            style={[s.btn, !enabled && s.disabled]}>
                            <Text style={s.btnText} accessibilityRole="text"
                                accessibilityLabel={t(strOf(label, 300))}>{t(strOf(label, 300))}</Text>
                        </TouchableOpacity>
                    ))}
                </View>
            </View>
</View>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    card: {
        backgroundColor: safeGet(colors, "surface"), borderWidth: 1,
        borderColor: safeGet(colors, "border"), borderRadius: safeGet(radius, "lg"),
        padding: 14, marginTop: 12,
    },
    cardTitle: {
        fontSize: 16, fontWeight: "700", color: safeGet(colors, "text"),
    },
    body: { fontSize: 14, color: safeGet(colors, "textMuted"), marginTop: 4 },
    warn: { fontSize: 14, color: palette.danger, marginTop: 4 },
    actionsRow: {
        flexDirection: "row", flexWrap: "wrap", gap: 8,
        marginTop: 10,
    },
    btn: {
        borderWidth: 1, borderColor: safeGet(colors, "border"),
        borderRadius: safeGet(radius, "md"), paddingHorizontal: 14,
        paddingVertical: 10, minHeight: 48,
        justifyContent: "center",
    },
    disabled: { opacity: 0.5 },
    btnText: { fontSize: 14, fontWeight: "700", color: safeGet(colors, "text") },
    primaryBtn: {
        backgroundColor: safeGet(colors, "primary"), borderRadius: safeGet(radius, "md"),
        paddingHorizontal: 14, paddingVertical: 10, minHeight: 48,
        justifyContent: "center", marginTop: 10,
    },
    primaryBtnText: {
        fontSize: 14, fontWeight: "700", color: safeGet(colors, "primaryFg"),
    },
    input: { minHeight: 44, justifyContent: "center",
        backgroundColor: safeGet(colors, "surfaceElevated"), borderWidth: 1,
        borderColor: safeGet(colors, "border"), borderRadius: safeGet(radius, "md"),
        paddingHorizontal: 12, paddingVertical: 10,
        color: safeGet(colors, "text"), marginTop: 8,
    },
});
