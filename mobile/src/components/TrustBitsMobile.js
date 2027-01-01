// Trust bits (competitor-gap batch 4, slice B): mobile mirror of
// web components/listings/TrustBits.js — defect disclosure field,
// optional masked identifier, pre-publish risk preview, detail
// disclosure/identifier/percentile blocks, safety tips and the
// safe-meeting viewing proposal modal. Declared is always labelled
// declared/unverified; unknown codes render nothing invented.
import { useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
    View, Text, TextInput, TouchableOpacity, Pressable, StyleSheet, Modal,
    ScrollView, Platform, ActivityIndicator, Share,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import DateTimePicker from "@react-native-community/datetimepicker";
import {
    ShieldCheck, ShieldAlert, TriangleAlert, CalendarClock, X, Square, SquareCheck,
} from "lucide-react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
import {
    DEFECT_LABELS, RISK_LEVEL_LABELS, RISK_REASON_LABELS,
    SAFETY_TIP_LABELS, defectCodesFor, labelOf, percentileScopeKey,
    trustMeaningLines, SAFE_MEETING_CHECKLIST_CODES,
    safeMeetingChecked, safeMeetingToggle,
} from "../trust";
import { useThemeMode } from "../ThemeContext";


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
        : (typeof v === "string" && v.trim() ? Number(v) : NaN);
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
export function DisclosureFieldMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const p = recOf(props);
    const category = safeGet(p, "category");
    const declaration = recOf(safeGet(p, "declaration"));
    const onChange = safeGet(p, "onChange");
    const error = strOf(safeGet(p, "error"), 500);
    const status = strOf(safeGet(declaration, "status"), 32);
    const items = listOf(safeGet(declaration, "items"), 200, 50)
        .map((item) => {
            const row = recOf(item);
            return { code: strOf(safeGet(row, "code"), 64),
                note: strOf(safeGet(row, "note"), 300) };
        }).filter((item) => item.code);
    const codes = listOf(callOf(defectCodesFor, category), 200, 50)
        .map((code) => strOf(code, 64)).filter(Boolean);
    const emit = (next) => callbackOf(onChange, undefined, next);
    const toggle = (code) => {
        const cleanCode = strOf(code, 64);
        const has = items.some((i) => i.code === cleanCode);
        emit({
            status: "has_defects",
            items: has ? items.filter((i) => i.code !== cleanCode)
                : [...items, { code: cleanCode, note: "" }]
                    .slice(0, 50),
        });
    };
    const radio = (value, label, testID) => (
        <TouchableOpacity testID={testID}
            accessibilityRole="radio" accessibilityLabel={label}
            accessibilityState={{ selected: status === value }}
            onPress={() => emit(value === "none_declared"
                ? { status: value, items: [] }
                : { status: value, items })}
            style={[s.radio, status === value && s.radioActive]}>
            <Text style={[s.radioText,
                status === value && s.radioTextActive]}
                accessibilityRole="text" accessibilityLabel={label}>
                {label}</Text>
        </TouchableOpacity>
    );
    const titleText = tr("الإفصاح عن العيوب");
    const hintText = tr("إجابتك تظهر للمشترين كما كتبتها — إفصاح البائع، غير موثّق من المنصة. الصدق هنا يبني ثقة ويقلل النزاعات.");
    const notePlaceholder = tr("تفصيل قصير (اختياري) — سيظهر للمشترين");
    const labelFor = (code) => tr(strOf(
        safeGet(DEFECT_LABELS, code), 200));
    return (
        <View testID="disclosure-field" style={s.card}
            accessibilityRole="text" accessibilityLabel={titleText}>
            <View style={s.titleRow}>
                <ShieldCheck size={18} color={safeGet(colors, "primary")} />
                <Text style={s.title} accessibilityRole="header"
                    accessibilityLabel={titleText}>{titleText}</Text>
            </View>
            <Text style={s.hint} accessibilityRole="text"
                accessibilityLabel={hintText}>
                {hintText}
            </Text>
            <View style={s.radioRow}>
                {radio("none_declared", tr("لا عيوب مُعلنة"), "disclosure-none")}
                {radio("has_defects", tr("يوجد عيوب مُعلنة"), "disclosure-has")}
            </View>
            {status === "has_defects" && (
                <View>
                    <View style={s.chipRow}>
                        {codes.map((code) => {
                            const active = items
                                .some((i) => i.code === code);
                            const chipLabel = labelFor(code);
                            return (
                                <TouchableOpacity key={code}
                                    testID={`defect-${code}`}
                                    accessibilityRole="checkbox"
                                    accessibilityLabel={chipLabel}
                                    accessibilityState={{
                                        selected: active,
                                        checked: active }}
                                    onPress={() => toggle(code)}
                                    style={[s.chip, active && s.chipActive]}>
                                    <Text style={[s.chipText,
                                        active && s.chipTextActive]}
                                        accessibilityRole="text"
                                        accessibilityLabel={chipLabel}>
                                        {chipLabel}
                                    </Text>
                                </TouchableOpacity>
                            );
                        })}
                    </View>
                    {items.map((item) => {
                        const itemLabel = labelFor(item.code)
                            + (item.code === "other" ? " *" : "");
                        return (
                        <View key={item.code} style={{ marginTop: 8 }}>
                            <Text style={s.hint}
                                accessibilityRole="text"
                                accessibilityLabel={itemLabel}>
                                {itemLabel}
                            </Text>
                            <TextInput testID={`defect-note-${item.code}`}
                                value={item.note} maxLength={300}
                                accessibilityRole="text"
                                accessibilityLabel={itemLabel}
                                onChangeText={(note) => emit({
                                    status: "has_defects",
                                    items: items.map((i) => (
                                        i.code === item.code
                                            ? { ...i,
                                                note: strOf(note, 300) }
                                            : i)),
                                })}
                                placeholder={notePlaceholder}
                                placeholderTextColor={safeGet(colors, "textMuted")}
                                style={s.input} />
                        </View>
                        );
                    })}
                </View>
            )}
            {!!error && (
                <Text testID="disclosure-error" style={s.error}
                    accessibilityRole="alert" accessibilityLabel={error}>
                    {error}</Text>
            )}
        </View>
    );
}

export function IdentifierFieldMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const p = recOf(props);
    const kind = strOf(safeGet(p, "kind"), 32);
    const value = strOf(safeGet(p, "value"), 20);
    const onChange = safeGet(p, "onChange");
    const existingMasked = strOf(safeGet(p, "existingMasked"), 64);
    const onClearExisting = safeGet(p, "onClearExisting");
    if (!kind) return null;
    const titleText = kind === "imei"
        ? tr("رقم IMEI (مُدخل من البائع) — اختياري")
        : tr("رقم الهيكل/الشاسيه (مُدخل من البائع) — اختياري");
    const existingLine = tr("المُعلن حاليًا") + ": " + existingMasked
        + " — " + tr("اتركه فارغًا للإبقاء عليه، أو اكتب رقمًا جديدًا لاستبداله.");
    const clearLabel = tr("حذف الرقم المُعلن");
    const hintText = tr("يُحفظ مقنّعًا فقط (لا يُخزَّن الرقم الكامل) ويظهر للمشترين مقنّعًا مع وسم «غير موثّق من المنصة». يساعد على كشف إعادة استخدام الرقم في إعلانات أخرى.");
    return (
        <View testID={`identifier-field-${kind}`} style={s.card}
            accessibilityRole="text" accessibilityLabel={titleText}>
            <Text style={s.title} accessibilityRole="header"
                accessibilityLabel={titleText}>
                {titleText}
            </Text>
            <TextInput testID={`identifier-input-${kind}`}
                value={value}
                onChangeText={(v) => callbackOf(onChange, undefined,
                    strOf(v, kind === "imei" ? 20 : 17))}
                accessibilityRole="text" accessibilityLabel={titleText}
                keyboardType={kind === "imei" ? "numeric" : "default"}
                autoCapitalize="characters"
                maxLength={kind === "imei" ? 20 : 17}
                placeholder={kind === "imei" ? "15" : "17"}
                placeholderTextColor={safeGet(colors, "textMuted")}
                style={[s.input, { textAlign: "left", marginTop: 8 }]} />
            {!!existingMasked && !value && (
                <View style={{ marginTop: 6 }}>
                    <Text style={s.hint} accessibilityRole="text"
                        accessibilityLabel={existingLine}>
                        {existingLine}
                    </Text>
                    <TouchableOpacity testID="identifier-clear"
                        accessibilityRole="button"
                        accessibilityLabel={clearLabel}
                        onPress={() => callbackOf(onClearExisting)}>
                        <Text style={[s.hint, { color: palette.danger, fontWeight: "800" }]}
                            accessibilityRole="text"
                            accessibilityLabel={clearLabel}>
                            {clearLabel}
                        </Text>
                    </TouchableOpacity>
                </View>
            )}
            <Text style={[s.hint, { marginTop: 6 }]}
                accessibilityRole="text" accessibilityLabel={hintText}>
                {hintText}
            </Text>
        </View>
    );
}

export function RiskPreviewMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const p = recOf(props);
    const draft = safeGet(p, "draft");
    const countryCode = strOf(safeGet(p, "countryCode"), 8);
    const [result, setResult] = useState(null);
    const seqRef = useRef(0);
    const draftKey = (() => {
        try {
            const text = JSON.stringify(draft || {});
            return typeof text === "string" && text.length <= 20000
                ? text : "";
        } catch { return ""; }
    })();
    const ready = Boolean(strOf(safeGet(draft, "category"), 64))
        && Boolean(draftKey);
    useEffect(() => {
        if (!ready) { safeSet(setResult, null); return undefined; }
        const seq = ++seqRef.current;
        const tid = callOf(setTimeout, () => {
            let body;
            try { body = JSON.parse(draftKey); } catch { return; }
            reqOf("post", "/listings/risk-preview",
                { ...spreadOf(body),
                    country_code: countryCode || undefined })
                .then((res) => {
                    if (seqRef.current === seq) {
                        const data = safeGet(res, "data");
                        safeSet(setResult,
                            data == null ? null : recOf(data));
                    }
                })
                .catch(() => {
                    if (seqRef.current === seq) {
                        safeSet(setResult, null);
                    }
                });
        }, 700);
        return () => callOf(clearTimeout, tid);
    }, [draftKey, countryCode, ready]);
    const cleanResult = result == null ? null : recOf(result);
    const level = strOf(safeGet(cleanResult, "level"), 32);
    const levelKey = strOf(callOf(labelOf, RISK_LEVEL_LABELS, level), 200);
    const reasons = listOf(safeGet(cleanResult, "reasons"), 200, 50)
        .map((r) => strOf(callOf(labelOf, RISK_REASON_LABELS,
            strOf(safeGet(recOf(r), "code"), 64)), 200))
        .filter(Boolean).slice(0, 20);
    const routesToReview = safeGet(cleanResult, "routes_to_review")
        === true;
    if (!cleanResult) return null;
    const titleText = tr("فحص الثقة قبل النشر");
    const levelText = levelKey ? tr(levelKey) : "";
    const reasonTexts = reasons.map((key) => tr(key));
    const noNotesText = tr("لا ملاحظات ثقة على إعلانك حتى الآن.");
    const reviewText = tr("قد يحتاج إعلانك مراجعة يدوية قبل النشر — عدّل النقاط أعلاه لتسريع النشر. المراجعة ليست رفضًا.");
    return (
        <View testID="risk-preview-panel"
            accessibilityRole="text" accessibilityLabel={titleText}
            style={[s.card, level === "high" && s.cardWarn]}>
            <View style={s.titleRow}>
                <ShieldAlert size={18} color={safeGet(colors, "primary")} />
                <Text style={s.title} accessibilityRole="header"
                    accessibilityLabel={titleText}>{titleText}</Text>
                {!!levelText && (
                    <Text testID="risk-level" style={s.hint}
                        accessibilityRole="text"
                        accessibilityLabel={levelText}>{levelText}</Text>
                )}
            </View>
            {reasonTexts.length > 0 ? reasonTexts.map((text, i) => (
                <View key={text + "-" + i} style={s.tipRow}>
                    <TriangleAlert size={16} color={colors.warning} />
                    <Text style={[s.tipText, { flex: 1 }]}
                        accessibilityRole="text"
                        accessibilityLabel={text}>{text}</Text>
                </View>
            )) : (
                <Text style={s.hint} accessibilityRole="text"
                    accessibilityLabel={noNotesText}>
                    {noNotesText}
                </Text>
            )}
            {!!routesToReview && (
                <Text testID="risk-review-note"
                    accessibilityRole="alert"
                    accessibilityLabel={reviewText}
                    style={[s.hint, { color: palette.warning, fontWeight: "800" }]}>
                    {reviewText}
                </Text>
            )}
        </View>
    );
}

export function DisclosureBlockMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const disclosure = safeGet(recOf(props), "disclosure");
    const clean = recOf(disclosure);
    const status = strOf(safeGet(clean, "status"), 32);
    const items = listOf(safeGet(clean, "items"), 200, 50)
        .map((item) => {
            const row = recOf(item);
            const code = strOf(safeGet(row, "code"), 64);
            const key = strOf(callOf(labelOf, DEFECT_LABELS, code), 200);
            return { code, note: strOf(safeGet(row, "note"), 300),
                label: key ? tr(key) : "" };
        }).filter((item) => item.code && item.label);
    if (!disclosure || typeof disclosure !== "object"
        || status === "not_required") return null;
    const titleText = tr("الإفصاح عن العيوب");
    const hintText = tr("إفصاح البائع — غير موثّق من المنصة");
    const notDeclaredText = tr("لم يُفصح البائع عن العيوب — اسأله عن حالة السلعة قبل الشراء.");
    const noneDeclaredText = tr("صرّح البائع أنه لا توجد عيوب مُعلنة.");
    return (
        <View testID="disclosure-block" style={s.detailCard}
            accessibilityRole="text" accessibilityLabel={titleText}>
            <View style={s.titleRow}>
                <ShieldCheck size={20} color={safeGet(colors, "primary")} />
                <Text style={s.detailTitle} accessibilityRole="header"
                    accessibilityLabel={titleText}>{titleText}</Text>
            </View>
            <Text style={s.hint} accessibilityRole="text"
                accessibilityLabel={hintText}>
                {hintText}
            </Text>
            {status === "not_declared" && (
                <Text testID="disclosure-not-declared"
                    accessibilityRole="alert"
                    accessibilityLabel={notDeclaredText}
                    style={[s.body, { color: palette.warning, fontWeight: "800" }]}>
                    {notDeclaredText}
                </Text>
            )}
            {status === "none_declared" && (
                <Text testID="disclosure-none-declared" style={s.body}
                    accessibilityRole="text"
                    accessibilityLabel={noneDeclaredText}>
                    {noneDeclaredText}
                </Text>
            )}
            {status === "has_defects" && items.map((item) => (
                <View key={item.code} style={{ marginTop: 6 }}>
                    <View style={[s.chip, s.chipActive, { alignSelf: "flex-start" }]}
                        accessibilityRole="text"
                        accessibilityLabel={item.label}>
                        <Text style={[s.chipText, s.chipTextActive]}
                            accessibilityRole="text"
                            accessibilityLabel={item.label}>
                            {item.label}
                        </Text>
                    </View>
                    {!!item.note && <Text style={s.body}
                        accessibilityRole="text"
                        accessibilityLabel={item.note}>
                        {item.note}</Text>}
                </View>
            ))}
        </View>
    );
}

export function IdentifiersBlockMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const identifiers = safeGet(recOf(props), "identifiers");
    const rows = ["imei", "vin"]
        .map((kind) => {
            const row = recOf(safeGet(identifiers, kind));
            return { kind, masked: strOf(safeGet(row, "masked"), 64) };
        }).filter((row) => row.masked);
    if (!rows.length) return null;
    const titleText = tr("أرقام مُعلنة من البائع");
    const unverifiedText = tr("غير موثّق من المنصة");
    const hintText = tr("قارن الرقم الكامل على السلعة وأوراقها عند المعاينة قبل أي دفع.");
    const rowTexts = rows.map((row) => ({
        kind: row.kind,
        text: (row.kind === "imei"
            ? tr("رقم IMEI (مُدخل من البائع)")
            : tr("رقم الهيكل/الشاسيه (مُدخل من البائع)"))
            + "  " + row.masked + "  · " + unverifiedText,
    }));
    return (
        <View testID="identifiers-block" style={s.detailCard}
            accessibilityRole="text" accessibilityLabel={titleText}>
            <Text style={s.detailTitle} accessibilityRole="header"
                accessibilityLabel={titleText}>{titleText}</Text>
            {rowTexts.map((row) => (
                <Text key={row.kind} style={[s.body, { marginTop: 4 }]}
                    accessibilityRole="text"
                    accessibilityLabel={row.text}>
                    {row.text}
                </Text>
            ))}
            <Text style={[s.hint, { marginTop: 4 }]}
                accessibilityRole="text" accessibilityLabel={hintText}>
                {hintText}
            </Text>
        </View>
    );
}

export function PricePercentileBadgeMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const p = recOf(props);
    const block = safeGet(p, "block");
    const onPress = safeGet(p, "onPress");
    const clean = recOf(block);
    const pctRaw = numOf(safeGet(clean, "cheaper_than_pct"));
    const samples = clampOf(safeGet(clean, "samples"),
        0, 1000000000);
    const warning = safeGet(clean, "warning") === true
        || Boolean(safeGet(clean, "warning"));
    const pct = pctRaw == null ? null
        : Math.round(Math.min(100, Math.max(0, pctRaw)));
    const dateText = dateOf(safeGet(clean, "computed_at"), true);
    const scopeText = tr(strOf(callOf(percentileScopeKey,
        strOf(safeGet(clean, "scope"), 64)), 200));
    if (!block || typeof block !== "object" || pct == null
        || !samples) return null;
    const headline = tr("أقل من {pct}٪ من مشابهات {scope}")
        .replace("{pct}", String(pct))
        .replace("{scope}", scopeText);
    const samplesLine = tr("بناءً على {samples} إعلانًا مشابهًا")
        .replace("{samples}", String(Math.round(samples)))
        + (dateText ? ` · ${tr("حُسب في")} ${dateText}` : "");
    const warningText = tr("سعر أقل بكثير من السوق — تحقق جيدًا قبل أي تحويل");
    const badgeLabel = tr("السعر مقارنة بالسوق");
    const inner = (
        <View>
            <Text style={[s.body, { fontWeight: "900" }]}
                accessibilityRole="text" accessibilityLabel={headline}>
                {headline}
            </Text>
            <Text style={s.hint} accessibilityRole="text"
                accessibilityLabel={samplesLine}>
                {samplesLine}
            </Text>
            {!!warning && (
                <View style={s.tipRow}>
                    <TriangleAlert size={16} color={palette.warning} />
                    <Text testID="price-percentile-warning"
                        accessibilityRole="alert"
                        accessibilityLabel={warningText}
                        style={[s.tipText, { flex: 1, color: palette.warning, fontWeight: "800" }]}>
                        {warningText}
                    </Text>
                </View>
            )}
        </View>
    );
    const style = [s.detailCard, warning && s.cardWarn];
    return warning && typeof onPress === "function" ? (
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={badgeLabel} testID="price-percentile-badge"
            onPress={() => callbackOf(onPress)} style={style}>{inner}</TouchableOpacity>
    ) : (
        <View testID="price-percentile-badge" style={style}
            accessibilityRole="text" accessibilityLabel={badgeLabel}>
            {inner}</View>
    );
}

export function SafetyTipsMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const tips = safeGet(recOf(props), "tips");
    const rows = listOf(tips, 200, 50)
        .map((tip) => {
            const code = typeof tip === "string" ? tip
                : strOf(safeGet(recOf(tip), "code"), 64);
            return strOf(callOf(labelOf, SAFETY_TIP_LABELS,
                strOf(code, 64)), 200);
        }).filter(Boolean).slice(0, 20);
    const fallback = (() => {
        try {
            return Object.values(recOf(SAFETY_TIP_LABELS))
                .slice(0, 20).map((v) => strOf(v, 200))
                .filter(Boolean);
        } catch { return []; }
    })();
    const shown = rows.length ? rows : fallback;
    const shownTexts = shown.map((key) => tr(key));
    return (
        <View testID="safety-tips" accessibilityRole="text"
            accessibilityLabel={shownTexts[0] || ""}>
            {shownTexts.map((text, i) => (
                <View key={text + "-" + i} style={s.tipRow}>
                    <ShieldCheck size={16} color={safeGet(colors, "primary")} />
                    <Text style={[s.tipText, { flex: 1 }]}
                        accessibilityRole="text"
                        accessibilityLabel={text}>{text}</Text>
                </View>
            ))}
        </View>
    );
}

export function ViewingProposeModal(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const p = recOf(props);
    const visible = safeGet(p, "visible") === true;
    const listing = safeGet(p, "listing");
    const listingId = idOf(safeGet(listing, "id"));
    const countryCode = strOf(safeGet(p, "countryCode"), 8);
    const conversationId = strOf(safeGet(p, "conversationId"), 128);
    const onClose = safeGet(p, "onClose");
    const onDone = safeGet(p, "onDone");
    const [when, setWhen] = useState(
        () => new Date(Date.now() + 2 * 60 * 60 * 1000));
    const [pickerMode, setPickerMode] = useState(null);
    const [place, setPlace] = useState("");
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState("");
    const busyRef = useRef(false);
    const cleanWhen = (() => {
        try {
            const d = when instanceof Date ? when : new Date(when);
            return Number.isFinite(d.getTime())
                ? d : new Date(Date.now() + 2 * 60 * 60 * 1000);
        } catch {
            return new Date(Date.now() + 2 * 60 * 60 * 1000);
        }
    })();
    const cleanPickerMode = pickerMode === "date"
        || pickerMode === "time" ? pickerMode : null;
    const cleanPlace = strOf(place, 120);
    const cleanNote = strOf(note, 500);
    const isBusy = busy === true;
    const cleanErr = strOf(err, 500);
    const titleText = tr("موعد معاينة آمن");
    const closeLabel = tr("إغلاق");
    const hintText = tr("اقترح موعدًا ومكانًا عامًا لمعاينة السلعة. لا دفع ولا تحويل عبر المنصة — المعاينة أولًا.");
    const whenLabel = tr("موعد المعاينة");
    const dateText = (() => {
        try { return strOf(cleanWhen.toLocaleDateString(), 64); }
        catch { return ""; }
    })();
    const timeText = (() => {
        try {
            return strOf(cleanWhen.toLocaleTimeString([], {
                hour: "2-digit", minute: "2-digit",
            }), 64);
        } catch { return ""; }
    })();
    const placeLabel = tr("مكان عام للمقابلة");
    const placePlaceholder = tr("اسم مكان عام فقط — لا تكتب عنوان منزلك");
    const noteLabel = tr("ملاحظة (اختياري)");
    const submitLabel = tr("اقترح موعد معاينة");
    const closeOf = () => callbackOf(onClose);
    const submit = async () => {
        if (busyRef.current) return;
        safeSet(setErr, "");
        if (cleanWhen.getTime() < Date.now() + 30 * 60 * 1000) {
            safeSet(setErr, tr("اختر موعدًا بعد 30 دقيقة على الأقل من الآن"));
            return;
        }
        if (cleanPlace.trim().length < 3) {
            safeSet(setErr, tr("اكتب اسم مكان عام للمقابلة"));
            return;
        }
        busyRef.current = true;
        safeSet(setBusy, true);
        try {
            await reqOf("post", "/viewings", {
                listing_id: listingId,
                proposed_at: cleanWhen.toISOString(),
                place_name: cleanPlace.trim().slice(0, 120),
                note: cleanNote.trim().slice(0, 500) || undefined,
                conversation_id: conversationId || undefined,
                country_code: countryCode || undefined,
            });
            callbackOf(onDone);
            callbackOf(onClose);
        } catch (e) {
            safeSet(setErr,
                errOf(e, tr("تعذر إرسال اقتراح المعاينة")));
        } finally {
            busyRef.current = false;
            safeSet(setBusy, false);
        }
    };
    const pickOf = (selected) => {
        safeSet(setPickerMode, null);
        try {
            if (!selected) return;
            const d = selected instanceof Date
                ? selected : new Date(selected);
            if (Number.isFinite(d.getTime())) safeSet(setWhen, d);
        } catch { /* best-effort */ }
    };
    return (
        <Modal visible={visible} transparent animationType="slide"
            onRequestClose={closeOf}>
            <View style={s.modalBg}>
                <Pressable accessibilityRole="button" accessibilityLabel="إغلاق" onPress={closeOf} style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} />
                <ScrollView style={s.modalSheet}
                    contentContainerStyle={{ padding: 18, gap: 10 }}>
                    <View style={[s.titleRow, { justifyContent: "space-between" }]}>
                        <View style={s.titleRow}>
                            <CalendarClock size={20} color={safeGet(colors, "primary")} />
                            <Text style={s.detailTitle}
                                accessibilityRole="header"
                                accessibilityLabel={titleText}>
                                {titleText}
                            </Text>
                        </View>
                        <TouchableOpacity onPress={closeOf}
                            accessibilityRole="button"
                            accessibilityLabel={closeLabel}
                            testID="viewing-close">
                            <X size={22} color={safeGet(colors, "textMuted")} />
                        </TouchableOpacity>
                    </View>
                    <Text style={s.hint} accessibilityRole="text"
                        accessibilityLabel={hintText}>
                        {hintText}
                    </Text>
                    <Text style={s.label} accessibilityRole="text"
                        accessibilityLabel={whenLabel}>{whenLabel}</Text>
                    <View style={{ flexDirection: "row", gap: 8 }}>
                        <TouchableOpacity testID="viewing-date"
                            accessibilityRole="button"
                            accessibilityLabel={dateText}
                            style={[s.input, { flex: 1 }]}
                            onPress={() => safeSet(setPickerMode, "date")}>
                            <Text style={s.body}
                                accessibilityRole="text"
                                accessibilityLabel={dateText}>
                                {dateText}
                            </Text>
                        </TouchableOpacity>
                        <TouchableOpacity testID="viewing-time"
                            accessibilityRole="button"
                            accessibilityLabel={timeText}
                            style={[s.input, { flex: 1 }]}
                            onPress={() => safeSet(setPickerMode, "time")}>
                            <Text style={s.body}
                                accessibilityRole="text"
                                accessibilityLabel={timeText}>
                                {timeText}
                            </Text>
                        </TouchableOpacity>
                    </View>
                    {!!cleanPickerMode && (
                        <DateTimePicker value={cleanWhen}
                            mode={cleanPickerMode}
                            display={strOf(safeGet(Platform, "OS"), 16)
                                === "ios" ? "spinner" : "default"}
                            minimumDate={new Date()}
                            onChange={(_e, selected) => pickOf(selected)} />
                    )}
                    <Text style={s.label} accessibilityRole="text"
                        accessibilityLabel={placeLabel}>{placeLabel}</Text>
                    <TextInput testID="viewing-place" value={cleanPlace}
                        maxLength={120}
                        accessibilityRole="text"
                        accessibilityLabel={placeLabel}
                        onChangeText={boundedSetter(setPlace, 120)}
                        placeholder={placePlaceholder}
                        placeholderTextColor={safeGet(colors, "textMuted")}
                        style={s.input} />
                    <Text style={s.label} accessibilityRole="text"
                        accessibilityLabel={noteLabel}>{noteLabel}</Text>
                    <TextInput testID="viewing-note" value={cleanNote}
                        maxLength={500}
                        accessibilityRole="text"
                        accessibilityLabel={noteLabel}
                        onChangeText={boundedSetter(setNote, 500)}
                        style={s.input} />
                    <SafeMeetingChecklistMobile scope={listingId} place={cleanPlace} when={`${dateText} ${timeText}`.trim()} />
                    {!!cleanErr && (
                        <Text testID="viewing-error" style={s.error}
                            accessibilityRole="alert"
                            accessibilityLabel={cleanErr}>
                            {cleanErr}
                        </Text>
                    )}
                    <TouchableOpacity testID="viewing-submit"
                        accessibilityRole="button"
                        accessibilityLabel={submitLabel}
                        accessibilityState={{
                            disabled: isBusy, busy: isBusy }}
                        disabled={isBusy} onPress={submit}
                        style={[s.submitBtn, isBusy && { opacity: 0.5 }]}>
                        {isBusy
                            ? <ActivityIndicator color={safeGet(colors, "primaryFg")} />
                            : <Text style={s.submitText}
                                accessibilityRole="text"
                                accessibilityLabel={submitLabel}>
                                {submitLabel}
                            </Text>}
                    </TouchableOpacity>
                </ScrollView>
            </View>
        </Modal>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    card: {
        backgroundColor: safeGet(colors, "surface"), borderWidth: 1,
        borderColor: safeGet(colors, "border") || palette.surfaceSunken,
        borderRadius: safeGet(radius, "lg"), padding: 12, marginTop: 12, gap: 8,
    },
    detailCard: {
        backgroundColor: safeGet(colors, "surface"), borderWidth: 1,
        borderColor: safeGet(colors, "border") || palette.surfaceSunken,
        borderRadius: safeGet(radius, "lg"), padding: 14, marginTop: 12, gap: 4,
    },
    cardWarn: {
        borderColor: palette.warningBg,
        backgroundColor: palette.warningBg,
    },
    titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    title: { fontSize: 14, fontWeight: "700", color: safeGet(colors, "text") },
    detailTitle: { fontSize: 16, fontWeight: "900", color: safeGet(colors, "text") },
    label: { fontSize: 12, fontWeight: "700", color: safeGet(colors, "text") },
    hint: { fontSize: 12, color: safeGet(colors, "textMuted"), lineHeight: 16 },
    body: { fontSize: 14, color: safeGet(colors, "text"), lineHeight: 19 },
    error: { fontSize: 12, fontWeight: "700", color: palette.danger },
    radioRow: { flexDirection: "row", gap: 8 },
    radio: { minHeight: 44, justifyContent: "center",
        flex: 1, paddingVertical: 10, borderRadius: safeGet(radius, "md"),
        borderWidth: 1, borderColor: safeGet(colors, "border") || palette.surfaceSunken,
        backgroundColor: safeGet(colors, "surfaceElevated"), alignItems: "center",
    },
    radioActive: {
        backgroundColor: safeGet(colors, "primary"), borderColor: safeGet(colors, "primary"),
    },
    radioText: { fontSize: 14, fontWeight: "700", color: safeGet(colors, "text") },
    radioTextActive: { color: safeGet(colors, "primaryFg") },
    chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    chip: { minHeight: 44, justifyContent: "center",
        paddingHorizontal: 10, paddingVertical: 6,
        borderRadius: safeGet(radius, "full"), borderWidth: 1,
        borderColor: safeGet(colors, "border") || palette.surfaceSunken,
        backgroundColor: safeGet(colors, "surfaceElevated"),
    },
    chipActive: {
        backgroundColor: palette.warningBg,
        borderColor: palette.warningBg,
    },
    chipText: { fontSize: 12, fontWeight: "700", color: safeGet(colors, "text") },
    chipTextActive: { color: palette.warning },
    input: { minHeight: 44, justifyContent: "center",
        backgroundColor: safeGet(colors, "surfaceElevated"), borderWidth: 1,
        borderColor: safeGet(colors, "border") || palette.surfaceSunken,
        borderRadius: safeGet(radius, "md"), paddingHorizontal: 12,
        paddingVertical: 10, fontSize: 16, color: safeGet(colors, "text"),
    },
    tipRow: {
        flexDirection: "row", alignItems: "flex-start", gap: 6,
        marginTop: 4,
    },
    tipText: { fontSize: 12, color: safeGet(colors, "text"), lineHeight: 16 },
    modalBg: {
        flex: 1, backgroundColor: palette.mediaOverlay,
        justifyContent: "flex-end",
    },
    modalSheet: {
        backgroundColor: safeGet(colors, "surface"),
        borderTopLeftRadius: safeGet(radius, "xl"), borderTopRightRadius: safeGet(radius, "xl"),
        maxHeight: "92%",
    },
    submitBtn: {
        backgroundColor: safeGet(colors, "primary"), borderRadius: safeGet(radius, "lg"),
        paddingVertical: 14, alignItems: "center",
    },
    submitText: {
        color: safeGet(colors, "primaryFg"), fontSize: 16, fontWeight: "700",
    },
    meaningText: { fontSize: 12, color: safeGet(colors, "textMuted"), lineHeight: 17, marginTop: 2 },
    checklistCard: {
        borderWidth: 1, borderColor: safeGet(colors, "border") || palette.surfaceSunken,
        borderRadius: safeGet(radius, "lg"), padding: 12, marginTop: 8, gap: 4,
        backgroundColor: safeGet(colors, "surface"),
    },
    checklistHead: { flexDirection: "row", alignItems: "center", gap: 6 },
    checklistTitle: { fontSize: 14, fontWeight: "700", color: safeGet(colors, "text") },
    checklistRow: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 8, minHeight: 48 },
    checklistBox: { fontSize: 16, color: safeGet(colors, "primary") },
    checklistActions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 6 },
    checklistBtn: {
        borderWidth: 1, borderColor: safeGet(colors, "border") || palette.surfaceSunken,
        borderRadius: safeGet(radius, "md"), paddingHorizontal: 14,
        paddingVertical: 10, minHeight: 48, justifyContent: "center",
    },
    checklistBtnText: { fontSize: 12, fontWeight: "700", color: safeGet(colors, "text") },
});

// S09: written honest meaning beside every badge/level (mobile twin
// of web TrustMeaning): phone confirmed != identity, confirmed
// deals N != guarantee, official identity legally blocked.
export function TrustMeaningMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const p = recOf(props);
    const lines = listOf(callOf(trustMeaningLines, safeGet(p, "trust")), 12, 8);
    if (!lines.length) return null;
    const shown = safeGet(p, "compact") === true ? lines.slice(0, 1) : lines;
    return (
        <View testID="trust-meaning">
            {shown.map((line) => {
                const text = tr(strOf(safeGet(recOf(line), "key"), 500))
                    .replace("{n}", String(safeGet(recOf(line), "n") ?? 0));
                return (
                    <Text key={strOf(safeGet(recOf(line), "id"), 64)}
                        testID={`trust-meaning-${strOf(safeGet(recOf(line), "id"), 64)}`}
                        style={s.meaningText} accessibilityRole="text"
                        accessibilityLabel={text}>{text}</Text>
                );
            })}
        </View>
    );
}

// S09: interactive safe-meeting checklist, synced to the account
// (GET/PUT /trust/safe-meeting-checklist) with AsyncStorage fallback.
export function SafeMeetingChecklistMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const p = recOf(props);
    const scope = strOf(safeGet(p, "scope"), 64).replace(/[^A-Za-z0-9_-]/g, "") || "general";
    const storageKey = `shaary:safe-meeting:${scope}`;
    const place = strOf(safeGet(p, "place"), 200);
    const when = strOf(safeGet(p, "when"), 100);
    const title = strOf(safeGet(p, "title"), 200);
    const [checked, setChecked] = useState([]);
    const [shareNote, setShareNote] = useState("");
    useEffect(() => {
        let active = true;
        Promise.resolve(callOf(safeGet(AsyncStorage, "getItem"), storageKey))
            .then((raw) => {
                if (active) safeSet(setChecked, safeMeetingChecked(raw));
            }).catch(() => {});
        Promise.resolve(callOf(safeGet(api, "get"), "/trust/safe-meeting-checklist"))
            .then((res) => {
                const data = recOf(safeGet(res, "data"));
                const items = recOf(safeGet(data, "items"));
                const fromServer = SAFE_MEETING_CHECKLIST_CODES
                    .filter((c) => safeGet(items, c) === true);
                if (active && fromServer.length) safeSet(setChecked, fromServer);
            }).catch(() => {});
        return () => { active = false; };
    }, [storageKey]);
    const persist = (next) => {
        safeSet(setChecked, next);
        try {
            const r = callOf(safeGet(AsyncStorage, "setItem"),
                storageKey, JSON.stringify(next));
            if (r && typeof r.catch === "function") r.catch(() => {});
        } catch (_) {}
        const items = {};
        for (const c of SAFE_MEETING_CHECKLIST_CODES) items[c] = next.includes(c);
        Promise.resolve(callOf(safeGet(api, "put"),
            "/trust/safe-meeting-checklist", { items })).catch(() => {});
    };
    const share = async () => {
        const lines = [tr("تفاصيل لقاء آمن من شاري")];
        if (title.trim()) lines.push(title.trim());
        if (place.trim()) lines.push(`${tr("مكان عام للمقابلة")}: ${place.trim()}`);
        if (when.trim()) lines.push(`${tr("موعد المعاينة")}: ${when.trim()}`);
        for (const code of SAFE_MEETING_CHECKLIST_CODES) {
            lines.push(`${checked.includes(code) ? "☑" : "☐"} ${tr(SAFETY_TIP_LABELS[code])}`);
        }
        try {
            await Share.share({ message: lines.join("\n") });
            safeSet(setShareNote, "");
        } catch (_) {
            safeSet(setShareNote, tr("تعذرت المشاركة — انسخ التفاصيل يدويًا"));
        }
    };
    const progress = tr("{done} من {total} خطوات مكتملة")
        .replace("{done}", String(checked.length))
        .replace("{total}", String(SAFE_MEETING_CHECKLIST_CODES.length));
    return (
        <View testID="safe-meeting-checklist" style={s.checklistCard}>
            <View style={s.checklistHead}>
                <ShieldCheck size={18} color={safeGet(colors, "primary")} />
                <Text style={[s.checklistTitle, { flex: 1 }]}>{tr("قائمة اللقاء الآمن")}</Text>
                <Text testID="safe-meeting-progress" style={s.meaningText}>{progress}</Text>
            </View>
            <Text style={s.meaningText}>
                {tr("علّم على كل خطوة قبل اللقاء؛ تُحفظ القائمة في حسابك وعلى جهازك.")}
            </Text>
            {SAFE_MEETING_CHECKLIST_CODES.map((code) => {
                const label = tr(SAFETY_TIP_LABELS[code]);
                const active = checked.includes(code);
                return (
                    <TouchableOpacity key={code} testID={`safe-meeting-${code}`}
                        accessibilityRole="checkbox" accessibilityLabel={label}
                        accessibilityState={{ checked: active }}
                        onPress={() => persist(safeMeetingToggle(checked, code))}
                        style={s.checklistRow}>
                        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{active ? <SquareCheck size={22} color={palette.primaryText} /> : <Square size={22} color={palette.textMuted} />}</View>
                        <Text style={[s.tipText, { flex: 1 }]}>{label}</Text>
                    </TouchableOpacity>
                );
            })}
            <View style={s.checklistActions}>
                <TouchableOpacity testID="safe-meeting-share" onPress={share}
                    accessibilityRole="button" accessibilityLabel={tr("مشاركة تفاصيل اللقاء")}
                    style={[s.checklistBtn, { backgroundColor: safeGet(colors, "primary") }]}>
                    <Text style={[s.checklistBtnText, { color: palette.onMedia }]}>{tr("مشاركة تفاصيل اللقاء")}</Text>
                </TouchableOpacity>
                <TouchableOpacity testID="safe-meeting-reset"
                    onPress={() => persist([])}
                    accessibilityRole="button" accessibilityLabel={tr("إعادة تعيين القائمة")}
                    style={s.checklistBtn}>
                    <Text style={s.checklistBtnText}>{tr("إعادة تعيين القائمة")}</Text>
                </TouchableOpacity>
            </View>
            {!!shareNote && (
                <Text testID="safe-meeting-share-note" accessibilityRole="alert"
                    style={s.meaningText}>{shareNote}</Text>
            )}
        </View>
    );
}
