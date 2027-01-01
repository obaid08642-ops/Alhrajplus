// Novel features round 2 (mobile mirror of web Novel2Bits):
// QR deal receipt (dual-confirm; code shown as text — no QR
// renderer in the mobile bundle yet), joint inspection
// checklist, community price vote, neighborhood heat,
// structured haggle. No money moves through the platform; the
// haggle floor and vote weights are never shown to buyers.
import { useCallback, useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
    View, Text, TouchableOpacity, StyleSheet, TextInput,
    } from "react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
import { toLatinDigits } from "../latinDigits";
import MyListingPickerMobile from "./MyListingPickerMobile";
import QrScanModalMobile from "./QrScanModalMobile";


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
const CONDITION_LABELS = {
    new: "جديد", // i18n-data: t() key
    like_new: "كالجديد", // i18n-data: t() key
    excellent: "ممتازة", // i18n-data: t() key
    good: "جيدة", // i18n-data: t() key
    fair: "مقبولة", // i18n-data: t() key
    for_parts: "للقطع أو الصيانة", // i18n-data: t() key
};

function useFail() {
    const tr = makeTr(hookI18n());
    return (e) => alertOf(errOf(detailOf(e), tr("تعذر تنفيذ الإجراء")));
}

function Btn(props) {
    const pr = recOf(props);
    const label = strOf(safeGet(pr, "label"), 300);
    const onPress = safeGet(pr, "onPress");
    const primary = safeGet(pr, "primary") === true;
    const disabled = safeGet(pr, "disabled") === true;
    const testID = strOf(safeGet(pr, "testID"), 128) || undefined;
    const busyRef = useRef(false);
    const pressOf = () => {
        if (disabled || !busyGuard(busyRef)) return;
        let r;
        try { r = typeof onPress === "function" ? onPress() : undefined; }
        catch { busyDone(busyRef); return; }
        if (r && typeof r.then === "function") {
            Promise.resolve(r).catch(() => {})
                .finally(() => busyDone(busyRef));
        } else busyDone(busyRef);
    };
    return (
        <TouchableOpacity testID={testID} onPress={pressOf}
            disabled={disabled}
            accessibilityRole="button" accessibilityLabel={label}
            accessibilityState={{ disabled, selected: primary }}
            style={primary ? s.primaryBtn : s.btn}>
            <Text style={primary ? s.primaryBtnText : s.btnText}
                accessibilityRole="text" accessibilityLabel={label}>
                {label}
            </Text>
        </TouchableOpacity>
    );
}

export function Novel2Hub(props) {
    const pr = recOf(props);
    const user = safeGet(pr, "user");
    const countryCode = strOf(safeGet(pr, "countryCode"), 8);
    const initialListingId = strOf(safeGet(pr, "initialListingId"), 128);
    const dealReceiptId = strOf(safeGet(pr, "dealReceiptId"), 128);
    const dealReceiptCode = strOf(safeGet(pr, "dealReceiptCode"), 128);
    const tr = makeTr(hookI18n());
    const t = tr;
    const fail = useFail();
    const [listingIdRaw, setListingIdRaw] = useState(initialListingId);
    const [listingRaw, setListingRaw] = useState(null);
    const listingId = strOf(listingIdRaw, 128);
    const setListingId = boundedSetter(setListingIdRaw, 128);
    const listing = listingRaw && typeof listingRaw === "object"
        && !safeIsArray(listingRaw) ? listingRaw : null;
    const setListing = (v) => safeSet(setListingRaw, v);
    const loadRef = useRef(false);
    const loadListing = useCallback(async (id, silent) => {
        const cleanId = strOf(id, 128).trim();
        if (!cleanId || !busyGuard(loadRef)) return;
        try {
            const res = await reqOf("get", `/listings/${encodeURIComponent(cleanId)}`, {
                params: { country_code: countryCode },
            });
            const data = safeGet(res, "data");
            setListing(data && typeof data === "object"
                && !safeIsArray(data) ? data : null);
        } catch (e) {
            if (!silent) { try { fail(e); } catch { /* noop */ } }
            setListing(null);
        } finally { busyDone(loadRef); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [countryCode]);
    useEffect(() => {
        if (initialListingId) loadListing(initialListingId, true);
    }, [initialListingId, loadListing]);
    // Deep link shaary://deal-receipt/{id}?code=... names only the
    // receipt: resolve its listing from my receipts so the panel
    // (which filters by listing) actually shows it, code prefilled.
    useEffect(() => {
        if (!dealReceiptId || initialListingId || !user) return;
        let alive = true;
        reqOf("get", "/deal-receipts/mine").then((res) => {
            if (!alive) return;
            const items = safeGet(safeGet(res, "data"), "items");
            const rows = safeIsArray(items) ? items : [];
            const found = rows.find((r) => r && typeof r === "object"
                && strOf(safeGet(r, "id"), 128) === dealReceiptId);
            const lid = found ? strOf(safeGet(found, "listing_id"), 128) : "";
            if (lid) { setListingId(lid); loadListing(lid, true); }
        }).catch(() => {});
        return () => { alive = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [dealReceiptId, initialListingId, user]);
    const titleText = t("أدوات الصفقة الآمنة");
    const bodyText = t("أدخل معرّف الإعلان لاستخدام إيصال QR وقائمة الفحص وتصويت السعر وحرارة الطلب والتفاوض المنظم");
    const idLabel = t("معرّف الإعلان");
    const idPlaceholder = t("معرّف الإعلان");
    const openLabel = t("فتح أدوات الإعلان");
    const listingTitle = strOf(safeGet(listing, "title"), 300);
    const listingPrice = moneyOf(safeGet(listing, "price"));
    const listingCurrency = strOf(safeGet(listing, "currency"), 16);
    const listingLine = listing
        ? listingTitle + " · " + listingPrice + " " + listingCurrency : "";
    const pickerChange = (id) => {
        const cleanId = strOf(id, 128);
        setListingId(cleanId);
        if (cleanId) loadListing(cleanId);
    };
    const openOf = () => loadListing(listingId.trim());

    return (
        <View testID="novel2-hub">
            <View style={s.card}>
                <Text style={s.cardTitle} accessibilityRole="header"
                    accessibilityLabel={titleText}>
                    {titleText}
                </Text>
                <Text style={s.body} accessibilityRole="text"
                    accessibilityLabel={bodyText}>
                    {bodyText}
                </Text>
                <MyListingPickerMobile value={listingId} countryCode={countryCode}
                    onChange={pickerChange} />
                <TextInput style={s.input} value={listingId}
                    accessibilityLabel={idLabel}
                    placeholder={idPlaceholder}
                    placeholderTextColor={safeGet(colors, "textMuted")}
                    onChangeText={setListingId} />
                <View style={s.actionsRow}>
                    <Btn primary label={openLabel}
                        onPress={openOf} />
                </View>
                {listing && (
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={listingLine}>
                        {listingLine}
                    </Text>
                )}
            </View>
            {listing && (
                <>
                    <PriceVotePanel listing={listing} user={user} />
                    <HeatPanel listing={listing} />
                    <HagglePanel listing={listing} user={user} />
                    <DealReceiptPanel listing={listing}
                        user={user} dealReceiptId={dealReceiptId}
                        dealReceiptCode={dealReceiptCode} />
                    <InspectionPanel listing={listing} user={user} />
                    <HeatTopPanel city={strOf(safeGet(listing, "city"), 128)}
                        countryCode={countryCode} />
                </>
            )}
        </View>
    );
}

function PriceVotePanel(props) {
    const pr = recOf(props);
    const listing = recOf(safeGet(pr, "listing"));
    const user = safeGet(pr, "user");
    const listingId = idOf(safeGet(listing, "id"));
    const tr = makeTr(hookI18n());
    const t = tr;
    const fail = useFail();
    const [dataRaw, setDataRaw] = useState(null);
    const data = dataRaw && typeof dataRaw === "object"
        && !safeIsArray(dataRaw) ? dataRaw : null;
    const setData = (v) => safeSet(setDataRaw, v);
    const voteRef = useRef(false);
    const load = useCallback(() => {
        const req = user
            ? reqOf("get", `/listings/${encodeURIComponent(listingId)}/price-vote/mine`)
            : reqOf("get", `/listings/${encodeURIComponent(listingId)}/price-vote`, {
                params: { country_code: strOf(safeGet(listing, "country_code"), 8) },
            });
        req.then((res) => {
            const d = safeGet(res, "data");
            setData(d && typeof d === "object" && !safeIsArray(d) ? d : null);
        }).catch(() => setData(null));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [listingId, user]);
    useEffect(() => { load(); }, [load]);
    const vote = async (value) => {
        const cleanValue = value === "expensive" ? "expensive" : "fair";
        if (!busyGuard(voteRef)) return;
        try {
            const res = safeGet(data, "my_vote") === cleanValue
                ? await reqOf("delete",
                    `/listings/${encodeURIComponent(listingId)}/price-vote`)
                : await reqOf("post",
                    `/listings/${encodeURIComponent(listingId)}/price-vote`,
                    { vote: cleanValue });
            const d = safeGet(res, "data");
            setData(d && typeof d === "object" && !safeIsArray(d) ? d : null);
        } catch (e) { try { fail(e); } catch { /* noop */ } }
        finally { busyDone(voteRef); }
    };
    const sellerId = safeGet(listing, "user_id")
        ?? safeGet(safeGet(listing, "seller"), "id");
    const isOwner = Boolean(user) && sellerId != null
        && strOf(sellerId, 128) === strOf(safeGet(user, "id"), 128);
    const titleText = t("رأي المجتمع في السعر");
    const fairPct = clampOf(safeGet(data, "fair_pct"), 0, 100, 0);
    const expensivePct = clampOf(safeGet(data, "expensive_pct"), 0, 100, 0);
    const voters = clampOf(safeGet(data, "distinct_voters"), 0, 100000000, 0);
    const voteLine = safeGet(data, "available")
        ? `${t("عادل")}: ${fairPct}% · `
            + `${t("غالٍ")}: ${expensivePct}% `
            + `(${voters} ${t("مصوّت")})`
        : t("لا أصوات كافية بعد لعرض نسبة موثوقة");
    const noteText = t("صوت واحد لكل مستخدم، ويُرجَّح بسجل الجدية، ولا تظهر النسبة إلا بعد حد أدنى من المصوّتين");
    const fairLabel = t("السعر عادل");
    const expensiveLabel = t("السعر غالٍ");
    const myVote = strOf(safeGet(data, "my_vote"), 32);

    return (
        <View style={s.card} testID="price-vote-panel">
            <Text style={s.cardTitle} accessibilityRole="header"
                accessibilityLabel={titleText}>
                {titleText}
            </Text>
            <Text style={s.body} accessibilityRole="text"
                accessibilityLabel={voteLine}>
                {voteLine}
            </Text>
            {user && !isOwner && (
                <View style={s.actionsRow}>
                    <Btn testID="price-vote-fair"
                        primary={myVote === "fair"}
                        label={fairLabel}
                        onPress={() => vote("fair")} />
                    <Btn testID="price-vote-expensive"
                        primary={myVote === "expensive"}
                        label={expensiveLabel}
                        onPress={() => vote("expensive")} />
                </View>
            )}
            <Text style={s.body} accessibilityRole="text"
                accessibilityLabel={noteText}>
                {noteText}
            </Text>
        </View>
    );
}

function HeatPanel(props) {
    const pr = recOf(props);
    const listing = recOf(safeGet(pr, "listing"));
    const tr = makeTr(hookI18n());
    const t = tr;
    const [dataRaw, setDataRaw] = useState(null);
    const data = dataRaw && typeof dataRaw === "object"
        && !safeIsArray(dataRaw) ? dataRaw : null;
    const setData = (v) => safeSet(setDataRaw, v);
    const category = strOf(safeGet(listing, "category"), 128);
    const city = strOf(safeGet(listing, "city"), 128);
    const countryCode = strOf(safeGet(listing, "country_code"), 8);
    useEffect(() => {
        if (!category || !city) return;
        reqOf("get", "/market/heat", {
            params: { category, city, country_code: countryCode },
        }).then((res) => {
            const d = safeGet(res, "data");
            setData(d && typeof d === "object" && !safeIsArray(d) ? d : null);
        }).catch(() => setData(null));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [category, city, countryCode]);
    if (!data) return null;
    const levels = {
        very_hot: "طلب مرتفع جدًا", // i18n-data: t() key
        hot: "طلب مرتفع", // i18n-data: t() key
        warm: "طلب متوسط", // i18n-data: t() key
        cold: "طلب منخفض", // i18n-data: t() key
    };
    const titleText = t("حرارة الطلب في الحي");
    const levelKey = strOf(safeGet(data, "level"), 64);
    const heatIndex = clampOf(safeGet(data, "heat_index"), 0, 100, 0);
    const heatLine = safeGet(data, "available")
        ? `${t(strOf(safeGet(levels, levelKey), 200) || levelKey)} · `
            + `${heatIndex}/100 · ${t("عينة")} `
            + `${strOf(safeGet(data, "sample_band"), 64)} · `
            + `${t("إعلانات نشطة")}: `
            + `${clampOf(safeGet(data, "active_supply"), 0, 100000000, 0)}`
        : t("لا بيانات طلب كافية في هذه المدينة والفئة بعد");
    const noteText = t("من البحوث المحفوظة وطلبات الشراء في آخر 30 يومًا، ولا يُعرض إلا بعد حد أدنى من المستخدمين");
    return (
        <View style={s.card} testID="heat-panel">
            <Text style={s.cardTitle} accessibilityRole="header"
                accessibilityLabel={titleText}>
                {titleText}
            </Text>
            <Text style={s.body} accessibilityRole="text"
                accessibilityLabel={heatLine}>
                {heatLine}
            </Text>
            <Text style={s.body} accessibilityRole="text"
                accessibilityLabel={noteText}>
                {noteText}
            </Text>
        </View>
    );
}

function HeatTopPanel(props) {
    const pr = recOf(props);
    const city = strOf(safeGet(pr, "city"), 128);
    const countryCode = strOf(safeGet(pr, "countryCode"), 8);
    const tr = makeTr(hookI18n());
    const t = tr;
    const [itemsRaw, setItemsRaw] = useState(null);
    const setItems = (v) => safeSet(setItemsRaw, v);
    useEffect(() => {
        if (!city) return;
        reqOf("get", "/market/heat/top", {
            params: { city, country_code: countryCode },
        }).then((res) => setItems(safeGet(safeGet(res, "data"), "items")))
            .catch(() => setItems([]));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [city, countryCode]);
    const items = rowsOf(itemsRaw, 200, 20, (item) => {
        const category = strOf(safeGet(item, "category"), 128);
        if (!category) return null;
        return { category,
            heat_index: clampOf(safeGet(item, "heat_index"), 0, 100, 0) };
    });
    if (!items.length) return null;
    const titleText = t("الأكثر طلبًا في مدينتك");
    return (
        <View style={s.card} testID="heat-top-panel">
            <Text style={s.cardTitle} accessibilityRole="header"
                accessibilityLabel={titleText}>
                {titleText}
            </Text>
            {items.map((item) => (
                <Text key={item.category} style={s.body}
                    accessibilityRole="text"
                    accessibilityLabel={item.category}>
                    {item.category} · {item.heat_index}/100
                </Text>
            ))}
        </View>
    );
}

function HagglePanel(props) {
    const pr = recOf(props);
    const listing = recOf(safeGet(pr, "listing"));
    const user = safeGet(pr, "user");
    const listingId = idOf(safeGet(listing, "id"));
    const tr = makeTr(hookI18n());
    const t = tr;
    const fail = useFail();
    const [ruleRaw, setRuleRaw] = useState(null);
    const [modeRaw, setModeRaw] = useState("pct");
    const [valueRaw, setValueRaw] = useState("");
    const [autoCounterRaw, setAutoCounterRaw] = useState(true);
    const rule = ruleRaw && typeof ruleRaw === "object"
        && !safeIsArray(ruleRaw) ? ruleRaw : null;
    const setRule = (v) => safeSet(setRuleRaw, v);
    const mode = modeRaw === "floor" ? "floor" : "pct";
    const setMode = (v) => safeSet(setModeRaw, v === "floor" ? "floor" : "pct");
    const value = strOf(valueRaw, 32);
    const setValue = boundedSetter(setValueRaw, 32);
    const autoCounter = autoCounterRaw === true;
    const setAutoCounter = (v) => safeSet(setAutoCounterRaw, v === true);
    const sellerId = safeGet(listing, "user_id")
        ?? safeGet(safeGet(listing, "seller"), "id");
    const isOwner = Boolean(user) && sellerId != null
        && strOf(sellerId, 128) === strOf(safeGet(user, "id"), 128);
    const busyRef = useRef(false);
    const load = useCallback(() => {
        if (!user) return;
        reqOf("get", `/listings/${encodeURIComponent(listingId)}/haggle-rule`)
            .then((res) => {
                const d = safeGet(res, "data");
                setRule(d && typeof d === "object" && !safeIsArray(d) ? d : null);
            }).catch(() => setRule(null));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [listingId, user]);
    useEffect(() => { load(); }, [load]);
    if (!user) return null;
    const cleanAmount = mode === "pct"
        ? clampOf(value, 0, 100) : clampOf(value, 0, 1000000000000);
    const save = async () => {
        if (cleanAmount == null || !busyGuard(busyRef)) return;
        try {
            const body = mode === "pct"
                ? { max_discount_pct: cleanAmount,
                    auto_counter: autoCounter }
                : { floor_price: cleanAmount,
                    auto_counter: autoCounter };
            const res = await reqOf("put",
                `/listings/${encodeURIComponent(listingId)}/haggle-rule`, body);
            const d = safeGet(res, "data");
            setRule(d && typeof d === "object" && !safeIsArray(d) ? d : null);
            alertOf(t("تم تفعيل التفاوض المنظم"));
        } catch (e) { try { fail(e); } catch { /* noop */ } }
        finally { busyDone(busyRef); }
    };
    const remove = async () => {
        if (!busyGuard(busyRef)) return;
        try {
            const res = await reqOf("delete",
                `/listings/${encodeURIComponent(listingId)}/haggle-rule`);
            const d = safeGet(res, "data");
            setRule(d && typeof d === "object" && !safeIsArray(d) ? d : null);
        } catch (e) { try { fail(e); } catch { /* noop */ } }
        finally { busyDone(busyRef); }
    };
    const titleText = t("التفاوض المنظم");
    const guestText = safeGet(rule, "enabled")
        ? t("هذا البائع يستخدم التفاوض المنظم: العروض الأقل مما يقبله تُقابل بعرض مضاد تلقائي أو اعتذار مهذب")
        : t("قدّم عرضك من زر العروض في الإعلان");
    const ownerText = t("حدّد أقصى خصم أو حدًا أدنى سريًا؛ العروض الأقل منه تُقابل تلقائيًا بعرض مضاد أو اعتذار، دون إظهار حدك للمشترين");
    const ruleLine = safeGet(rule, "enabled")
        ? t("الحد الأدنى السري") + ": "
            + moneyOf(safeGet(rule, "floor_price"))
            + " · " + t("أقصى خصم") + ": "
            + clampOf(safeGet(rule, "max_discount_pct"), 0, 100, 0) + "%"
        : "";
    const pctLabel = t("أقصى خصم %");
    const floorLabel = t("حد أدنى للسعر");
    const autoLabel = t("عرض مضاد تلقائي بدل الاعتذار");
    const valueLabel = t("القيمة");
    const valuePlaceholder = t("القيمة");
    const saveLabel = t("تفعيل التفاوض المنظم");
    const removeLabel = t("إلغاء التفاوض المنظم");
    const ruleEnabled = safeGet(rule, "enabled") === true;

    return (
        <View style={s.card} testID="haggle-panel">
            <Text style={s.cardTitle} accessibilityRole="header"
                accessibilityLabel={titleText}>{titleText}</Text>
            {!isOwner && (
                <Text style={s.body} accessibilityRole="text"
                    accessibilityLabel={guestText}>
                    {guestText}
                </Text>
            )}
            {isOwner && (
                <>
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={ownerText}>
                        {ownerText}
                    </Text>
                    {ruleEnabled && (
                        <Text style={s.body} accessibilityRole="text"
                            accessibilityLabel={ruleLine}>
                            {ruleLine}
                        </Text>
                    )}
                    <View style={s.actionsRow}>
                        <Btn primary={mode === "pct"}
                            label={pctLabel}
                            onPress={() => setMode("pct")} />
                        <Btn primary={mode === "floor"}
                            label={floorLabel}
                            onPress={() => setMode("floor")} />
                        <Btn primary={autoCounter}
                            label={autoLabel}
                            onPress={() => setAutoCounter(
                                !autoCounter)} />
                    </View>
                    <TextInput style={s.input} value={value}
                        keyboardType="numeric"
                        accessibilityLabel={valueLabel}
                        placeholder={valuePlaceholder}
                        placeholderTextColor={safeGet(colors, "textMuted")}
                        onChangeText={setValue} />
                    <View style={s.actionsRow}>
                        <Btn primary testID="haggle-save"
                            label={saveLabel}
                            onPress={save} />
                        {ruleEnabled && (
                            <Btn label={removeLabel}
                                onPress={remove} />
                        )}
                    </View>
                </>
            )}
        </View>
    );
}

function DealReceiptPanel(props) {
    const pr = recOf(props);
    const listing = recOf(safeGet(pr, "listing"));
    const user = safeGet(pr, "user");
    const listingId = idOf(safeGet(listing, "id"));
    const tr = makeTr(hookI18n());
    const t = tr;
    const fail = useFail();
    const [itemsRaw, setItemsRaw] = useState([]);
    const [issuedRaw, setIssuedRaw] = useState(null);
    const [counterpartyRaw, setCounterpartyRaw] = useState("");
    const [priceRaw, setPriceRaw] = useState(
        strOf(safeGet(listing, "price"), 32));
    const [conditionRaw, setConditionRaw] = useState("good");
    const [consentRaw, setConsentRaw] = useState(false);
    const [codesRaw, setCodesRaw] = useState({});
    const [scanForRaw, setScanForRaw] = useState(null);
    const setItems = (v) => safeSet(setItemsRaw, v);
    const issued = issuedRaw && typeof issuedRaw === "object"
        && !safeIsArray(issuedRaw) ? issuedRaw : null;
    const setIssued = (v) => safeSet(setIssuedRaw, v);
    const counterparty = strOf(counterpartyRaw, 128);
    const setCounterparty = boundedSetter(setCounterpartyRaw, 128);
    const price = strOf(priceRaw, 32);
    const setPrice = boundedSetter(setPriceRaw, 32);
    const condition = safeGet(CONDITION_LABELS, conditionRaw)
        ? conditionRaw : "good";
    const setCondition = (v) => safeSet(setConditionRaw,
        safeGet(CONDITION_LABELS, v) ? v : "good");
    const consent = consentRaw === true;
    const setConsent = (v) => safeSet(setConsentRaw, v === true);
    const codes = recOf(codesRaw);
    const setCodes = (v) => safeSet(setCodesRaw, recOf(v));
    const scanFor = scanForRaw == null ? null : strOf(scanForRaw, 128);
    const setScanFor = (v) => safeSet(setScanForRaw,
        v == null ? null : strOf(v, 128));
    const busyRef = useRef(false);
    const load = useCallback(() => {
        reqOf("get", "/deal-receipts/mine")
            .then((res) => setItems(safeGet(safeGet(res, "data"), "items")))
            .catch(() => setItems([]));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    useEffect(() => { load(); }, [load]);
    const deepReceiptId = strOf(safeGet(pr, "dealReceiptId"), 128);
    const deepReceiptCode = strOf(safeGet(pr, "dealReceiptCode"), 128);
    useEffect(() => {
        // Prefill only: confirming still needs the explicit tap
        // (price/condition/consent are the counterparty's call).
        if (deepReceiptId && deepReceiptCode) {
            setCodesRaw((prev) => (recOf(prev)[deepReceiptId]
                ? prev
                : { ...spreadOf(recOf(prev)),
                    [deepReceiptId]: deepReceiptCode.slice(0, 64) }));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [deepReceiptId, deepReceiptCode]);
    const cleanPrice = clampOf(price, 0, 1000000000000);
    const issue = async () => {
        if (cleanPrice == null || !busyGuard(busyRef)) return;
        try {
            const res = await reqOf("post",
                `/listings/${encodeURIComponent(listingId)}/deal-receipt`, {
                    counterparty_id: counterparty.trim(),
                    final_price: cleanPrice, condition,
                    consent_public: consent,
                });
            const d = safeGet(res, "data");
            setIssued(d && typeof d === "object" && !safeIsArray(d) ? d : null);
            load();
        } catch (e) { try { fail(e); } catch { /* noop */ } }
        finally { busyDone(busyRef); }
    };
    const act = async (item, kind) => {
        const itemId = idOf(safeGet(item, "id"));
        if (!busyGuard(busyRef)) return;
        try {
            if (kind === "cancel") {
                await reqOf("post",
                    `/deal-receipts/${encodeURIComponent(itemId)}/cancel`, {});
            } else {
                await reqOf("post",
                    `/deal-receipts/${encodeURIComponent(itemId)}/confirm`, {
                        code: strOf(safeGet(codes, itemId), 64) || undefined,
                        final_price: clampOf(safeGet(item, "final_price"),
                            0, 1000000000000),
                        condition: safeGet(CONDITION_LABELS,
                            safeGet(item, "condition"))
                            ? safeGet(item, "condition") : "good",
                        consent_public: consent,
                    });
            }
            load();
        } catch (e) { try { fail(e); } catch { /* noop */ } }
        finally { busyDone(busyRef); }
    };
    const mine = rowsOf(itemsRaw, 200, 20, (item) => {
        if (strOf(safeGet(item, "listing_id"), 128) !== listingId) return null;
        const cond = strOf(safeGet(item, "condition"), 32);
        return {
            id: idOf(safeGet(item, "id")),
            final_price: moneyOf(safeGet(item, "final_price")),
            currency_code: strOf(safeGet(item, "currency_code"), 16),
            condition: cond,
            status: strOf(safeGet(item, "status"), 64),
            my_confirmed: safeGet(item, "my_confirmed") === true,
            initiator_id: strOf(safeGet(item, "initiator_id"), 128),
        };
    });
    const titleText = t("إيصال صفقة برمز QR");
    const bodyText = t("عند المقابلة: أنشئ الإيصال وأظهر رمز QR للطرف الآخر، ويؤكد الطرفان نفس السعر والحالة. الدفع خارج المنصة دائمًا");
    const counterpartyLabel = t("معرّف الطرف الآخر");
    const counterpartyPlaceholder = t("معرّف الطرف الآخر");
    const priceLabel = t("السعر النهائي المتفق عليه");
    const pricePlaceholder = t("السعر النهائي المتفق عليه");
    const consentLabel = t("أوافق على عرض سعر البيع المؤكد");
    const issueLabel = t("إنشاء إيصال الصفقة");
    const codeLabel = t("رمز الإيصال");
    const codePlaceholder = t("رمز الإيصال");
    const issuedCodeLabel = t("رمز الإيصال");
    const codeNote = t("يظهر مرة واحدة — أظهره للطرف الآخر عند المقابلة فقط");
    const issuedCode = strOf(safeGet(issued, "code"), 128);
    const scanLabel = t("امسح رمز QR");
    const confirmLabel = t("أؤكد السعر والحالة");
    const cancelLabel = t("إلغاء الإيصال");
    const userId = strOf(safeGet(user, "id"), 128);
    const codeChange = (itemId) => (v) => setCodes({
        ...spreadOf(codes), [itemId]: strOf(v, 64) });
    const scanCode = (code) => {
        if (scanFor) setCodes({ ...spreadOf(codes),
            [scanFor]: strOf(code, 64) });
        setScanFor(null);
    };

    return (
        <View style={s.card} testID="deal-receipt-panel">
            <Text style={s.cardTitle} accessibilityRole="header"
                accessibilityLabel={titleText}>
                {titleText}
            </Text>
            <Text style={s.body} accessibilityRole="text"
                accessibilityLabel={bodyText}>
                {bodyText}
            </Text>
            <TextInput style={s.input} value={counterparty}
                accessibilityLabel={counterpartyLabel}
                placeholder={counterpartyPlaceholder}
                placeholderTextColor={safeGet(colors, "textMuted")}
                onChangeText={setCounterparty} />
            <TextInput style={s.input} value={price}
                keyboardType="numeric"
                accessibilityLabel={priceLabel}
                placeholder={pricePlaceholder}
                placeholderTextColor={safeGet(colors, "textMuted")}
                onChangeText={setPrice} />
            <View style={s.actionsRow}>
                {Object.entries(CONDITION_LABELS).map(
                    ([k, label]) => (
                        <Btn key={k} primary={condition === k}
                            label={t(strOf(label, 200))}
                            onPress={() => setCondition(k)} />
                    ))}
                <Btn primary={consent}
                    label={consentLabel}
                    onPress={() => setConsent(!consent)} />
            </View>
            <View style={s.actionsRow}>
                <Btn primary testID="deal-receipt-issue"
                    label={issueLabel} onPress={issue} />
            </View>
            {issuedCode ? (
                <Text style={s.body} accessibilityRole="text"
                    accessibilityLabel={codeLabel}>
                    {issuedCodeLabel}: {issuedCode}
                    {"\n"}
                    {codeNote}
                </Text>
            ) : null}
            {mine.map((item) => (
                <View key={item.id} style={s.innerCard}>
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={item.status}>
                        {item.final_price} {item.currency_code}
                        {" · "}
                        {t(strOf(safeGet(CONDITION_LABELS, item.condition), 200)
                            || item.condition)}
                        {" · "}{item.status}
                    </Text>
                    {item.status === "pending"
                        && !item.my_confirmed && (
                        <>
                            {item.initiator_id !== userId && (
                                <TextInput style={s.input}
                                    accessibilityLabel={codeLabel}
                                    placeholder={codePlaceholder}
                                    placeholderTextColor={
                                        safeGet(colors, "textMuted")}
                                    onChangeText={codeChange(item.id)} />
                            )}
                            {item.initiator_id !== userId && (
                                <Btn testID={`deal-receipt-scan-${item.id}`}
                                    label={scanLabel}
                                    onPress={() => setScanFor(item.id)} />
                            )}
                            <View style={s.actionsRow}>
                                <Btn primary
                                    label={confirmLabel}
                                    onPress={() => act(
                                        item, "confirm")} />
                                <Btn label={cancelLabel}
                                    onPress={() => act(
                                        item, "cancel")} />
                            </View>
                        </>
                    )}
                </View>
            ))}
            <QrScanModalMobile visible={!!scanFor}
                onClose={() => setScanFor(null)}
                onCode={scanCode} />
        </View>
    );
}

function InspectionPanel(props) {
    const pr = recOf(props);
    const listing = recOf(safeGet(pr, "listing"));
    const user = safeGet(pr, "user");
    const listingId = idOf(safeGet(listing, "id"));
    const tr = makeTr(hookI18n());
    const t = tr;
    const fail = useFail();
    const [templateRaw, setTemplateRaw] = useState(null);
    const [itemsRaw, setItemsRaw] = useState([]);
    const [answersRaw, setAnswersRaw] = useState({});
    const [counterpartyRaw, setCounterpartyRaw] = useState("");
    const [notesRaw, setNotesRaw] = useState("");
    const [editingRaw, setEditingRaw] = useState(null);
    const template = templateRaw && typeof templateRaw === "object"
        && !safeIsArray(templateRaw) ? templateRaw : null;
    const setTemplate = (v) => safeSet(setTemplateRaw, v);
    const setItems = (v) => safeSet(setItemsRaw, v);
    const answers = recOf(answersRaw);
    const setAnswers = (v) => safeSet(setAnswersRaw, recOf(v));
    const counterparty = strOf(counterpartyRaw, 128);
    const setCounterparty = boundedSetter(setCounterpartyRaw, 128);
    const notes = strOf(notesRaw, 500);
    const setNotes = boundedSetter(setNotesRaw, 500);
    const editing = editingRaw == null ? null : strOf(editingRaw, 128);
    const setEditing = (v) => safeSet(setEditingRaw,
        v == null ? null : strOf(v, 128));
    const busyRef = useRef(false);
    const templateItems = rowsOf(safeGet(template, "items"), 200, 50, (item) => {
        const key = strOf(safeGet(item, "key"), 128);
        if (!key) return null;
        return { key, label_ar: strOf(safeGet(item, "label_ar"), 300) };
    });
    const cleanAnswers = Object.create(null);
    for (const item of templateItems) {
        const v = safeGet(answers, item.key);
        cleanAnswers[item.key] = v === "fail" || v === "na" ? v : "pass";
    }
    const load = useCallback(() => {
        reqOf("get", `/listings/${encodeURIComponent(listingId)}/inspection-template`)
            .then((res) => {
                const d = safeGet(res, "data");
                const tpl = d && typeof d === "object" && !safeIsArray(d)
                    ? d : null;
                setTemplate(tpl);
                const next = Object.create(null);
                for (const item of rowsOf(safeGet(tpl, "items"), 200, 50,
                    (x) => {
                        const key = strOf(safeGet(x, "key"), 128);
                        return key ? { key } : null;
                    })) next[item.key] = "pass";
                setAnswers(next);
            }).catch(() => setTemplate(null));
        reqOf("get", "/inspections/mine")
            .then((res) => setItems(safeGet(safeGet(res, "data"), "items")))
            .catch(() => setItems([]));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [listingId]);
    useEffect(() => { load(); }, [load]);
    const submit = async () => {
        if (!busyGuard(busyRef)) return;
        try {
            if (editing) {
                await reqOf("put",
                    `/inspections/${encodeURIComponent(editing)}`, {
                        answers: cleanAnswers, notes,
                    });
                setEditing(null);
            } else {
                await reqOf("post",
                    `/listings/${encodeURIComponent(listingId)}/inspections`, {
                        counterparty_id: counterparty.trim(),
                        answers: cleanAnswers, notes,
                    });
            }
            load();
        } catch (e) { try { fail(e); } catch { /* noop */ } }
        finally { busyDone(busyRef); }
    };
    const respond = async (item, action) => {
        const cleanAction = ["sign", "reject", "cancel"].includes(action)
            ? action : "reject";
        if (!busyGuard(busyRef)) return;
        try {
            await reqOf("post",
                `/inspections/${encodeURIComponent(idOf(safeGet(item, "id")))}/respond`, {
                    action: cleanAction,
                    version: clampOf(safeGet(item, "version"), 0, 1000000, 0),
                    content_hash: strOf(safeGet(item, "content_hash"), 256),
                });
            load();
        } catch (e) { try { fail(e); } catch { /* noop */ } }
        finally { busyDone(busyRef); }
    };
    const mine = rowsOf(itemsRaw, 200, 20, (item) => {
        if (strOf(safeGet(item, "listing_id"), 128) !== listingId) return null;
        const signedBy = safeGet(item, "signed_by");
        return {
            id: idOf(safeGet(item, "id")),
            status: strOf(safeGet(item, "status"), 64),
            version: clampOf(safeGet(item, "version"), 0, 1000000, 0),
            signedCount: safeIsArray(signedBy)
                ? Math.min(2, listOf(signedBy, 10, 2).length) : 0,
            my_signed: safeGet(item, "my_signed") === true,
            answers: recOf(safeGet(item, "answers")),
            notes: strOf(safeGet(item, "notes"), 500),
            creator_id: strOf(safeGet(item, "creator_id"), 128),
            content_hash: strOf(safeGet(item, "content_hash"), 256),
        };
    });
    const answerLabels = {
        pass: "سليم", // i18n-data: t() key
        fail: "فيه عيب", // i18n-data: t() key
        na: "لا ينطبق", // i18n-data: t() key
    };
    const titleText = t("قائمة فحص مشتركة موقّعة");
    const bodyText = t("افحصا معًا عند المقابلة ووقّعا نفس النسخة؛ أي تعديل يلغي توقيع الطرف الآخر حتى يراجع من جديد");
    const counterpartyLabel = t("معرّف الطرف الآخر");
    const counterpartyPlaceholder = t("معرّف الطرف الآخر");
    const notesLabel = t("ملاحظات الفحص");
    const notesPlaceholder = t("ملاحظات الفحص");
    const submitLabel = editing
        ? t("حفظ التعديل والتوقيع")
        : t("إنشاء القائمة وتوقيعها");
    const versionLabel = t("النسخة");
    const signedLabel = t("وقّع");
    const signLabel = t("أوقّع هذه النسخة");
    const rejectLabel = t("رفض القائمة");
    const editLabel = t("تعديل القائمة");
    const cancelLabel = t("إلغاء القائمة");
    const userId = strOf(safeGet(user, "id"), 128);
    const answerOf = (key, value) => () => setAnswers({
        ...spreadOf(cleanAnswers), [key]: value });
    const editOf = (item) => () => {
        setEditing(item.id);
        setAnswers(item.answers);
        setNotes(item.notes);
    };

    return (
        <View style={s.card} testID="inspection-panel">
            <Text style={s.cardTitle} accessibilityRole="header"
                accessibilityLabel={titleText}>
                {titleText}
            </Text>
            <Text style={s.body} accessibilityRole="text"
                accessibilityLabel={bodyText}>
                {bodyText}
            </Text>
            {!editing && (
                <TextInput style={s.input} value={counterparty}
                    accessibilityLabel={counterpartyLabel}
                    placeholder={counterpartyPlaceholder}
                    placeholderTextColor={safeGet(colors, "textMuted")}
                    onChangeText={setCounterparty} />
            )}
            {templateItems.map((item) => (
                <View key={item.key}>
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={item.label_ar}>{t(item.label_ar)}</Text>
                    <View style={s.actionsRow}>
                        {Object.entries(answerLabels).map(
                            ([k, label]) => (
                                <Btn key={k}
                                    primary={cleanAnswers[item.key] === k}
                                    label={t(strOf(label, 200))}
                                    onPress={answerOf(item.key, k)} />
                            ))}
                    </View>
                </View>
            ))}
            <TextInput style={s.input} value={notes} maxLength={500}
                accessibilityLabel={notesLabel}
                placeholder={notesPlaceholder}
                placeholderTextColor={safeGet(colors, "textMuted")}
                onChangeText={setNotes} />
            <View style={s.actionsRow}>
                <Btn primary testID="inspection-submit"
                    label={submitLabel}
                    onPress={submit} />
            </View>
            {mine.map((item) => (
                <View key={item.id} style={s.innerCard}>
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={item.status}>
                        {item.status} · {versionLabel} {item.version}
                        {" · "}{signedLabel}: {item.signedCount}/2
                    </Text>
                    {item.status === "pending_signatures" && (
                        <View style={s.actionsRow}>
                            {!item.my_signed && (
                                <>
                                    <Btn primary
                                        label={signLabel}
                                        onPress={() => respond(
                                            item, "sign")} />
                                    <Btn label={rejectLabel}
                                        onPress={() => respond(
                                            item, "reject")} />
                                </>
                            )}
                            <Btn label={editLabel}
                                onPress={editOf(item)} />
                            {item.creator_id === userId && (
                                <Btn label={cancelLabel}
                                    onPress={() => respond(
                                        item, "cancel")} />
                            )}
                        </View>
                    )}
                </View>
            ))}
        </View>
    );
}

const s = StyleSheet.create({
    card: {
        backgroundColor: safeGet(colors, "surface"), borderWidth: 1,
        borderColor: safeGet(colors, "border"), borderRadius: safeGet(radius, "lg"),
        padding: 14, marginTop: 12,
    },
    innerCard: {
        borderWidth: 1, borderColor: safeGet(colors, "border"),
        borderRadius: safeGet(radius, "md"), padding: 10, marginTop: 8,
    },
    cardTitle: {
        fontSize: 16, fontWeight: "700", color: safeGet(colors, "text"),
    },
    body: { fontSize: 14, color: safeGet(colors, "textMuted"), marginTop: 4 },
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
    btnText: { fontSize: 14, fontWeight: "700", color: safeGet(colors, "text") },
    primaryBtn: {
        backgroundColor: safeGet(colors, "primary"), borderRadius: safeGet(radius, "md"),
        paddingHorizontal: 14, paddingVertical: 10, minHeight: 48,
        justifyContent: "center",
    },
    primaryBtnText: {
        fontSize: 14, fontWeight: "700", color: safeGet(colors, "primaryFg"),
    },
    input: {
        backgroundColor: safeGet(colors, "surfaceElevated"), borderWidth: 1,
        borderColor: safeGet(colors, "border"), borderRadius: safeGet(radius, "md"),
        paddingHorizontal: 12, paddingVertical: 10,
        color: safeGet(colors, "text"), marginTop: 8,
    },
});
