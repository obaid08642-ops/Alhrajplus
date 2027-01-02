// Adjacent bits (final sweep A): mobile mirror of web
// components/listings/AdjacentBits.js — mode badge, detail blocks
// (vacation/reserved/barter/rental/confirmed price), reserve /
// rental / bundle / deal-confirmation modals and the live auction
// room panel. No payments anywhere; agreements are offline.
import { useCallback, useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
    View, Text, TextInput, TouchableOpacity, Pressable, StyleSheet, Modal,
    ScrollView, ActivityIndicator, AppState, } from "react-native";
import {
    Repeat, CalendarDays, Lock, Palmtree, BadgeCheck, X, Send,
    Pin, Radio, Square, SquareCheck,
} from "lucide-react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
// Rental date placeholders are relative to today (a hard-coded
// example date silently goes stale and reads as a past deadline).
function isoDayOffset(days) {
    const d = new Date(Date.now() + days * 86400000);
    return d.toISOString().slice(0, 10);
}
import { tr, useI18n } from "../I18nContext";
import {
    CASH_DIFFERENCE_LABELS, MODE_LABELS, bundleTotals, isReserved,
    labelOf, modeOf, rentalDays,
} from "../adjacent";
import { useThemeMode } from "../ThemeContext";
import { toLatinDigits } from "../latinDigits";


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
export function ModeBadgeMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const listing = safeGet(recOf(props), "listing");
    const mode = strOf(callOf(modeOf, listing), 32);
    const reserved = callOf(isReserved, listing) === true;
    if (mode === "standard" && !reserved) return null;
    const label = reserved
        ? tr("محجوز")
        : tr(strOf(callOf(labelOf, MODE_LABELS, mode), 200));
    if (!label) return null;
    return (
        <View style={s.badge} accessibilityRole="text"
            accessibilityLabel={label}>
            {mode === "barter"
                ? <Repeat size={16} color={safeGet(colors, "primaryFg")} />
                : mode === "rental"
                    ? <CalendarDays size={16} color={safeGet(colors, "primaryFg")} />
                    : <Lock size={16} color={safeGet(colors, "primaryFg")} />}
            <Text style={s.badgeText} accessibilityRole="text"
                accessibilityLabel={label}>{label}</Text>
        </View>
    );
}

export function AdjacentDetailBlocksMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const listing = safeGet(recOf(props), "listing");
    if (!listing || typeof listing !== "object") return null;
    const mode = strOf(callOf(modeOf, listing), 32);
    const vac = recOf(safeGet(listing, "seller_vacation"));
    const hasVac = Object.keys(vac).length > 0;
    const reserved = callOf(isReserved, listing) === true;
    const confirmed = recOf(safeGet(listing, "confirmed_sold_price"));
    const hasConfirmed = Object.keys(confirmed).length > 0;
    if (!hasVac && !reserved && mode === "standard" && !hasConfirmed) {
        return null;
    }
    const vacTitle = tr("البائع في إجازة");
    const vacBody = strOf(safeGet(vac, "message"))
        || tr("سيرد عند عودته");
    const vacEnds = dateOf(safeGet(vac, "ends_at"), true);
    const vacLine = vacBody + (vacEnds
        ? ` · ${tr("يعود")}: ${vacEnds}` : "");
    const reservedTitle = tr("محجوز مؤقتًا لمشترٍ آخر");
    const reservation = recOf(safeGet(listing, "reservation"));
    const reservedEnds = dateOf(safeGet(reservation, "expires_at"));
    const reservedLine = reservedEnds
        ? `${tr("ينتهي الحجز")}: ${reservedEnds}`
        : tr("قد يتحرر قريبًا");
    const barter = recOf(safeGet(listing, "barter"));
    const hasBarter = mode === "barter"
        && Object.keys(barter).length > 0;
    const barterTitle = tr("مقايضة");
    const haveLine = tr("عندي") + ": "
        + (strOf(safeGet(barter, "have_text"))
            || strOf(safeGet(listing, "title")));
    const wantLine = tr("أريد بدلًا") + ": "
        + strOf(safeGet(barter, "want_text"));
    const cashLine = tr("فرق نقدي") + ": " + tr(strOf(callOf(
        labelOf, CASH_DIFFERENCE_LABELS,
        strOf(safeGet(barter, "cash_difference"), 32)), 200));
    const rental = recOf(safeGet(listing, "rental_terms"));
    const hasRental = mode === "rental"
        && Object.keys(rental).length > 0;
    const rentalTitle = tr("إيجار باليوم");
    const minDays = clampOf(safeGet(rental, "min_days"), 1, 3650, 1);
    const maxDays = clampOf(safeGet(rental, "max_days"), 1, 3650, 30);
    const rentalLine = tr("السعر لليوم الواحد")
        + ` · ${minDays}–${maxDays} ${tr("يوم")}`;
    const deposit = moneyOf(safeGet(rental, "deposit_amount"));
    const depositLine = deposit
        ? tr("تأمين معلن") + ": " + deposit + " — "
            + tr("يُتفق عليه خارج المنصة، لا نحجز أي مبلغ") : "";
    const handoverLine = tr("التسليم والإرجاع موثّقان بصور حالة من الطرفين")
        + (safeGet(rental, "id_check_at_handover_declared")
            ? ` · ${tr("يطلب المالك إثبات هوية عند التسليم (لا تُرفع للمنصة)")}`
            : "");
    const confirmedTitle = tr("سعر بيع مؤكد من الطرفين");
    const confirmedLine = moneyOf(safeGet(confirmed, "final_price"))
        + " " + strOf(safeGet(confirmed, "currency_code"), 16);
    return (
        <View>
            {hasVac && (
                <View style={s.card} accessibilityRole="text"
                    accessibilityLabel={vacTitle}>
                    <View style={s.titleRow}>
                        <Palmtree size={18} color={safeGet(colors, "primary")} />
                        <Text style={s.title} accessibilityRole="header"
                            accessibilityLabel={vacTitle}>{vacTitle}</Text>
                    </View>
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={vacLine}>{vacLine}</Text>
                </View>
            )}
            {reserved && (
                <View style={s.card} accessibilityRole="text"
                    accessibilityLabel={reservedTitle}>
                    <View style={s.titleRow}>
                        <Lock size={18} color={safeGet(colors, "primary")} />
                        <Text style={s.title} accessibilityRole="header"
                            accessibilityLabel={reservedTitle}>
                            {reservedTitle}</Text>
                    </View>
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={reservedLine}>
                        {reservedLine}</Text>
                </View>
            )}
            {hasBarter && (
                <View style={s.card} accessibilityRole="text"
                    accessibilityLabel={barterTitle}>
                    <View style={s.titleRow}>
                        <Repeat size={18} color={safeGet(colors, "primary")} />
                        <Text style={s.title} accessibilityRole="header"
                            accessibilityLabel={barterTitle}>
                            {barterTitle}</Text>
                    </View>
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={haveLine}>{haveLine}</Text>
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={wantLine}>{wantLine}</Text>
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={cashLine}>{cashLine}</Text>
                </View>
            )}
            {hasRental && (
                <View style={s.card} accessibilityRole="text"
                    accessibilityLabel={rentalTitle}>
                    <View style={s.titleRow}>
                        <CalendarDays size={18} color={safeGet(colors, "primary")} />
                        <Text style={s.title} accessibilityRole="header"
                            accessibilityLabel={rentalTitle}>
                            {rentalTitle}</Text>
                    </View>
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={rentalLine}>{rentalLine}</Text>
                    {depositLine ? (
                        <Text style={s.body} accessibilityRole="text"
                            accessibilityLabel={depositLine}>
                            {depositLine}</Text>
                    ) : null}
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={handoverLine}>
                        {handoverLine}</Text>
                </View>
            )}
            {hasConfirmed && (
                <View style={s.card} accessibilityRole="text"
                    accessibilityLabel={confirmedTitle}>
                    <View style={s.titleRow}>
                        <BadgeCheck size={18} color={safeGet(colors, "primary")} />
                        <Text style={s.title} accessibilityRole="header"
                            accessibilityLabel={confirmedTitle}>
                            {confirmedTitle}</Text>
                    </View>
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={confirmedLine}>
                        {confirmedLine}</Text>
                </View>
            )}
        </View>
    );
}

function ActionModal(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const p = recOf(props);
    const visible = safeGet(p, "visible") === true;
    const title = strOf(safeGet(p, "title"), 200);
    const submitLabel = strOf(safeGet(p, "submitLabel"), 200);
    const busy = safeGet(p, "busy") === true;
    const children = safeGet(p, "children");
    const closeOf = () => callbackOf(safeGet(p, "onClose"));
    const submitOf = () => callbackOf(safeGet(p, "onSubmit"));
    return (
        <Modal visible={visible} transparent animationType="slide"
            onRequestClose={closeOf}>
            <View style={s.overlay}>
                <Pressable accessibilityRole="button" accessibilityLabel={tr("إغلاق")} onPress={closeOf} style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} />
                <View style={s.sheet} accessibilityRole="text"
                    accessibilityLabel={title}>
                    <View style={s.titleRow}>
                        <Text style={[s.title, { flex: 1 }]}
                            accessibilityRole="header"
                            accessibilityLabel={title}>{title}</Text>
                        <TouchableOpacity onPress={closeOf}
                            accessibilityRole="button"
                            style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
                            accessibilityLabel={tr("إغلاق")}>
                            <X size={22} color={safeGet(colors, "text")} />
                        </TouchableOpacity>
                    </View>
                    <ScrollView>{children}</ScrollView>
                    <TouchableOpacity style={s.primaryBtn}
                        accessibilityRole="button"
                        accessibilityLabel={submitLabel}
                        accessibilityState={{ disabled: busy, busy }}
                        disabled={busy} onPress={submitOf}>
                        {busy
                            ? <ActivityIndicator color={safeGet(colors, "primaryFg")} />
                            : <Text style={s.primaryBtnText}
                                accessibilityRole="text"
                                accessibilityLabel={submitLabel}>
                                {submitLabel}</Text>}
                    </TouchableOpacity>
                </View>
            </View>
        </Modal>
    );
}

export function ReserveActionMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const p = recOf(props);
    const listing = safeGet(p, "listing");
    const user = safeGet(p, "user");
    const navigation = safeGet(p, "navigation");
    const onLogin = safeGet(p, "onLogin");
    const autoOpen = safeGet(p, "autoOpen") === true;
    const listingId = idOf(safeGet(listing, "id"));
    const [open, setOpen] = useState(false);
    const [hours, setHours] = useState("24");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const cleanHours = strOf(hours, 10);
    const cleanMessage = strOf(message, 300);
    const isOpen = open === true;
    const isBusy = busy === true;
    const buttonText = tr("اطلب حجز الإعلان");
    const modalTitle = tr("طلب حجز مؤقت");
    const submitLabel = tr("إرسال طلب الحجز");
    const bodyText = tr("إذا قبل البائع يُحجز الإعلان لك وحده حتى انتهاء المدة. لا دفع عبر المنصة.");
    const hoursLabel = tr("مدة الحجز (ساعات)");
    const messageLabel = tr("رسالة للبائع (اختياري)");
    const submit = async () => {
        if (busyRef.current) return;
        busyRef.current = true;
        safeSet(setBusy, true);
        try {
            await reqOf("post", `/listings/${encodeURIComponent(listingId)}/reserve-request`, {
                hold_hours: clampOf(cleanHours, 1, 720, 24),
                message: cleanMessage,
            });
            safeSet(setOpen, false);
            alertOf(tr("أُرسل طلب الحجز للبائع"));
        } catch (e) {
            alertOf(errOf(detailOf(e), tr("تعذر إرسال طلب الحجز")));
        } finally { busyRef.current = false; safeSet(setBusy, false); }
    };
    const openOf = () => {
        if (user) safeSet(setOpen, true);
        else if (typeof onLogin === "function") { try { onLogin(); } catch { /* best-effort */ } }
        else navOf(navigation, "navigate", "Login");
    };
    // Journey-remaining: resume-after-login reopens this exact modal.
    const autoOpenedRef = useRef(false);
    useEffect(() => {
        if (autoOpen && user && !autoOpenedRef.current) {
            autoOpenedRef.current = true;
            safeSet(setOpen, true);
        }
    }, [autoOpen, user]);
    return (
        <>
            <TouchableOpacity style={s.actionBtn}
                accessibilityRole="button" accessibilityLabel={buttonText}
                onPress={openOf}>
                <Lock size={18} color={safeGet(colors, "primary")} />
                <Text style={s.actionText} accessibilityRole="text"
                    accessibilityLabel={buttonText}>{buttonText}</Text>
            </TouchableOpacity>
            <ActionModal visible={isOpen}
                onClose={() => safeSet(setOpen, false)}
                title={modalTitle} onSubmit={submit} busy={isBusy}
                submitLabel={submitLabel}>
                <Text style={s.body} accessibilityRole="text"
                    accessibilityLabel={bodyText}>{bodyText}</Text>
                <Text style={s.label} accessibilityRole="text"
                    accessibilityLabel={hoursLabel}>{hoursLabel}</Text>
                <TextInput value={cleanHours}
                    onChangeText={boundedSetter(setHours, 10)}
                    accessibilityRole="text" accessibilityLabel={hoursLabel}
                    keyboardType="numeric" style={s.input} />
                <Text style={s.label} accessibilityRole="text"
                    accessibilityLabel={messageLabel}>{messageLabel}</Text>
                <TextInput value={cleanMessage}
                    onChangeText={boundedSetter(setMessage, 300)}
                    accessibilityRole="text"
                    accessibilityLabel={messageLabel}
                    maxLength={300} multiline style={s.input} />
            </ActionModal>
        </>
    );
}

export function RentalActionMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const p = recOf(props);
    const listing = safeGet(p, "listing");
    const user = safeGet(p, "user");
    const navigation = safeGet(p, "navigation");
    const onLogin = safeGet(p, "onLogin");
    const autoOpen = safeGet(p, "autoOpen") === true;
    const listingId = idOf(safeGet(listing, "id"));
    const [open, setOpen] = useState(false);
    const [start, setStart] = useState("");
    const [end, setEnd] = useState("");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const cleanStart = strOf(start, 10);
    const cleanEnd = strOf(end, 10);
    const cleanMessage = strOf(message, 300);
    const isOpen = open === true;
    const isBusy = busy === true;
    const days = clampOf(callOf(rentalDays, cleanStart, cleanEnd),
        0, 3650);
    const price = clampOf(safeGet(listing, "price"),
        0, 1000000000000);
    const totalRaw = days && price
        ? Math.round(days * price * 100) / 100 : null;
    const total = totalRaw != null && Number.isFinite(totalRaw)
        ? totalRaw : null;
    const buttonText = tr("اطلب الإيجار");
    const modalTitle = tr("طلب إيجار باليوم");
    const submitLabel = tr("إرسال طلب الإيجار");
    const startLabel = tr("من تاريخ (YYYY-MM-DD)");
    const endLabel = tr("إلى تاريخ (YYYY-MM-DD)");
    const messageLabel = tr("رسالة للمالك (اختياري)");
    const totalLine = total != null
        ? `${days} ${tr("يوم")} · ${tr("الإجمالي التقديري")}: ${total.toLocaleString()} — ${tr("الدفع والتأمين خارج المنصة")}`
        : "";
    const submit = async () => {
        if (busyRef.current) return;
        busyRef.current = true;
        safeSet(setBusy, true);
        try {
            await reqOf("post", `/listings/${encodeURIComponent(listingId)}/rental-requests`, {
                start_date: cleanStart, end_date: cleanEnd,
                message: cleanMessage,
            });
            safeSet(setOpen, false);
            alertOf(tr("أُرسل طلب الإيجار للمالك"));
        } catch (e) {
            alertOf(errOf(detailOf(e), tr("تعذر إرسال طلب الإيجار")));
        } finally { busyRef.current = false; safeSet(setBusy, false); }
    };
    const openOf = () => {
        if (user) safeSet(setOpen, true);
        else if (typeof onLogin === "function") { try { onLogin(); } catch { /* best-effort */ } }
        else navOf(navigation, "navigate", "Login");
    };
    // Journey-remaining: resume-after-login reopens this exact modal.
    const autoOpenedRef = useRef(false);
    useEffect(() => {
        if (autoOpen && user && !autoOpenedRef.current) {
            autoOpenedRef.current = true;
            safeSet(setOpen, true);
        }
    }, [autoOpen, user]);
    return (
        <>
            <TouchableOpacity style={s.actionBtn}
                accessibilityRole="button" accessibilityLabel={buttonText}
                onPress={openOf}>
                <CalendarDays size={18} color={safeGet(colors, "primary")} />
                <Text style={s.actionText} accessibilityRole="text"
                    accessibilityLabel={buttonText}>{buttonText}</Text>
            </TouchableOpacity>
            <ActionModal visible={isOpen}
                onClose={() => safeSet(setOpen, false)}
                title={modalTitle} onSubmit={submit}
                busy={isBusy} submitLabel={submitLabel}>
                <Text style={s.label} accessibilityRole="text"
                    accessibilityLabel={startLabel}>{startLabel}</Text>
                <TextInput placeholderTextColor={palette.textMuted} value={cleanStart}
                    onChangeText={boundedSetter(setStart, 10)}
                    accessibilityRole="text" accessibilityLabel={startLabel}
                    placeholder={isoDayOffset(0)} style={s.input} />
                <Text style={s.label} accessibilityRole="text"
                    accessibilityLabel={endLabel}>{endLabel}</Text>
                <TextInput placeholderTextColor={palette.textMuted} value={cleanEnd}
                    onChangeText={boundedSetter(setEnd, 10)}
                    accessibilityRole="text" accessibilityLabel={endLabel}
                    placeholder={isoDayOffset(2)} style={s.input} />
                {total != null && (
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={totalLine}>{totalLine}</Text>
                )}
                <Text style={s.label} accessibilityRole="text"
                    accessibilityLabel={messageLabel}>{messageLabel}</Text>
                <TextInput value={cleanMessage}
                    onChangeText={boundedSetter(setMessage, 300)}
                    accessibilityRole="text"
                    accessibilityLabel={messageLabel}
                    maxLength={300} multiline style={s.input} />
            </ActionModal>
        </>
    );
}

export function BundleActionMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const p = recOf(props);
    const listing = safeGet(p, "listing");
    const user = safeGet(p, "user");
    const navigation = safeGet(p, "navigation");
    const onLogin = safeGet(p, "onLogin");
    const autoOpen = safeGet(p, "autoOpen") === true;
    const listingId = idOf(safeGet(listing, "id"));
    const sellerId = idOf(safeGet(listing, "user_id"));
    const [open, setOpen] = useState(false);
    const [rows, setRows] = useState(null);
    const [selected, setSelected] = useState(
        () => new Set([listingId]));
    const [discount, setDiscount] = useState("10");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const isOpen = open === true;
    const isBusy = busy === true;
    const cleanDiscount = strOf(discount, 10);
    const cleanMessage = strOf(message, 300);
    const selectedSet = new Set();
    try {
        if (selected && typeof selected.forEach === "function") {
            selected.forEach((v) => {
                if (selectedSet.size < 10) selectedSet.add(idOf(v));
            });
        }
    } catch { /* malformed selection degrades to empty */ }
    if (!selectedSet.size) selectedSet.add(listingId);
    const cleanRows = rows === null ? null : listOf(rows, 200, 20)
        .map((row) => {
            const r = recOf(row);
            return { id: idOf(safeGet(r, "id")),
                title: strOf(safeGet(r, "title")),
                price: clampOf(safeGet(r, "price"),
                    0, 1000000000000, 0) };
        });
    useEffect(() => {
        if (!isOpen || rows) return undefined;
        let active = true;
        reqOf("get", `/sellers/${encodeURIComponent(sellerId)}/listings`, {
            params: { limit: 20 },
        }).then((res) => {
            if (!active) return;
            const data = recOf(safeGet(res, "data"));
            const items = listOf(safeGet(data, "items"), 200, 20)
                .filter((row) => {
                    const r = recOf(row);
                    const price = numOf(safeGet(r, "price"));
                    const mode = strOf(safeGet(r, "listing_mode"), 32);
                    const reservation = recOf(safeGet(r, "reservation"));
                    return price != null && price > 1
                        && (!mode || mode === "standard")
                        && strOf(safeGet(reservation, "status"), 32)
                            !== "reserved";
                });
            safeSet(setRows, items);
        }).catch(() => { if (active) safeSet(setRows, []); });
        return () => { active = false; };
    }, [isOpen, rows, sellerId]);
    const chosen = (cleanRows || [])
        .filter((row) => selectedSet.has(row.id));
    const totalsRaw = recOf(callOf(bundleTotals,
        chosen.map((row) => row.price),
        clampOf(cleanDiscount, 0, 100, 0)));
    const subtotal = clampOf(safeGet(totalsRaw, "subtotal"),
        0, 10000000000000);
    const totalAfter = clampOf(safeGet(totalsRaw, "total"),
        0, 10000000000000);
    const totals = subtotal != null && totalAfter != null
        ? { subtotal, total: totalAfter } : null;
    const buttonText = tr("اشترِ حزمة بخصم من هذا البائع");
    const modalTitle = tr("عرض حزمة بخصم");
    const submitLabel = tr("إرسال عرض الحزمة");
    const bodyText = tr("اختر ٢–١٠ إعلانات من نفس البائع واقترح نسبة خصم. الدفع خارج المنصة عند الاتفاق.");
    const discountLabel = tr("نسبة الخصم المقترحة ٪");
    const messageLabel = tr("رسالة للبائع (اختياري)");
    const totalsLine = totals
        ? tr("المجموع قبل الخصم") + ": "
            + totals.subtotal.toLocaleString() + " · "
            + tr("الإجمالي بعد الخصم") + ": "
            + totals.total.toLocaleString() : "";
    const submit = async () => {
        if (busyRef.current) return;
        busyRef.current = true;
        safeSet(setBusy, true);
        try {
            await reqOf("post", "/bundle-offers", {
                listing_ids: [...selectedSet].slice(0, 10),
                discount_percent: clampOf(cleanDiscount, 0, 100, 0),
                message: cleanMessage,
                client_bundle_id: `mob-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
            });
            safeSet(setOpen, false);
            alertOf(tr("أُرسل عرض الحزمة للبائع"));
        } catch (e) {
            alertOf(errOf(detailOf(e), tr("تعذر إرسال عرض الحزمة")));
        } finally { busyRef.current = false; safeSet(setBusy, false); }
    };
    const toggle = (id) => {
        const cleanId = idOf(id);
        try {
            setSelected((prev) => {
                const next = new Set();
                try {
                    if (prev && typeof prev.forEach === "function") {
                        prev.forEach((v) => {
                            if (next.size < 10) next.add(idOf(v));
                        });
                    }
                } catch { /* malformed selection */ }
                if (next.has(cleanId)) next.delete(cleanId);
                else if (next.size < 10) next.add(cleanId);
                return next;
            });
        } catch { /* best-effort */ }
    };
    const openOf = () => {
        if (user) safeSet(setOpen, true);
        else if (typeof onLogin === "function") { try { onLogin(); } catch { /* best-effort */ } }
        else navOf(navigation, "navigate", "Login");
    };
    // Journey-remaining: resume-after-login reopens this exact modal.
    const autoOpenedRef = useRef(false);
    useEffect(() => {
        if (autoOpen && user && !autoOpenedRef.current) {
            autoOpenedRef.current = true;
            safeSet(setOpen, true);
        }
    }, [autoOpen, user]);
    return (
        <>
            <TouchableOpacity style={s.actionBtn}
                accessibilityRole="button" accessibilityLabel={buttonText}
                onPress={openOf}>
                <Text style={s.actionText} accessibilityRole="text"
                    accessibilityLabel={buttonText}>{buttonText}</Text>
            </TouchableOpacity>
            <ActionModal visible={isOpen}
                onClose={() => safeSet(setOpen, false)}
                title={modalTitle} onSubmit={submit} busy={isBusy}
                submitLabel={submitLabel}>
                <Text style={s.body} accessibilityRole="text"
                    accessibilityLabel={bodyText}>{bodyText}</Text>
                {cleanRows === null
                    ? <ActivityIndicator color={safeGet(colors, "primary")} />
                    : cleanRows.map((row) => (
                        <TouchableOpacity key={row.id}
                            accessibilityRole="checkbox"
                            accessibilityLabel={row.title}
                            accessibilityState={{
                                checked: selectedSet.has(row.id) }}
                            onPress={() => toggle(row.id)}
                            style={s.checkRow}>
                            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{selectedSet.has(row.id) ? <SquareCheck size={22} color={palette.primaryText} /> : <Square size={22} color={palette.textMuted} />}</View>
                            <Text style={[s.body, { flex: 1 }]}
                                accessibilityRole="text"
                                accessibilityLabel={row.title}>
                                {row.title}</Text>
                            <Text style={s.body} accessibilityRole="text"
                                accessibilityLabel={moneyOf(row.price)}>
                                {moneyOf(row.price)}</Text>
                        </TouchableOpacity>
                    ))}
                <Text style={s.label} accessibilityRole="text"
                    accessibilityLabel={discountLabel}>
                    {discountLabel}</Text>
                <TextInput value={cleanDiscount}
                    onChangeText={boundedSetter(setDiscount, 10)}
                    accessibilityRole="text"
                    accessibilityLabel={discountLabel}
                    keyboardType="numeric" style={s.input} />
                {totals && (
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={totalsLine}>{totalsLine}</Text>
                )}
                <Text style={s.label} accessibilityRole="text"
                    accessibilityLabel={messageLabel}>{messageLabel}</Text>
                <TextInput value={cleanMessage}
                    onChangeText={boundedSetter(setMessage, 300)}
                    accessibilityRole="text"
                    accessibilityLabel={messageLabel}
                    maxLength={300} multiline style={s.input} />
            </ActionModal>
        </>
    );
}

export function DealConfirmActionMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const p = recOf(props);
    const listing = safeGet(p, "listing");
    const user = safeGet(p, "user");
    const isOwner = safeGet(p, "isOwner") === true;
    const navigation = safeGet(p, "navigation");
    const onLogin = safeGet(p, "onLogin");
    const autoOpen = safeGet(p, "autoOpen") === true;
    const listingId = idOf(safeGet(listing, "id"));
    const sellerId = idOf(safeGet(listing, "user_id"));
    const [open, setOpen] = useState(false);
    const [price, setPrice] = useState(() => {
        const n = clampOf(safeGet(listing, "price"),
            0, 1000000000000);
        return n != null && n > 0 ? String(n) : "";
    });
    const [buyerId, setBuyerId] = useState("");
    const [consent, setConsent] = useState(true);
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const isOpen = open === true;
    const isBusy = busy === true;
    const cleanPrice = strOf(price, 20);
    const cleanBuyerId = strOf(buyerId, 128);
    const cleanConsent = consent === true;
    const buttonText = tr("تأكيد سعر البيع النهائي");
    const modalTitle = tr("تأكيد سعر الصفقة");
    const submitLabel = tr("إرسال التأكيد");
    const bodyText = tr("يُسجَّل السعر فقط إذا أكّده الطرفان بنفس الرقم. يساعد سجل الأسعار المؤكدة المشترين على معرفة الأسعار الحقيقية.");
    const buyerLabel = tr("معرّف المشتري");
    const priceLabel = tr("السعر النهائي");
    const consentLabel = tr("أوافق على عرض السعر المؤكد علنًا على الإعلان");
    const submit = async () => {
        if (busyRef.current) return;
        busyRef.current = true;
        safeSet(setBusy, true);
        try {
            await reqOf("post",
                `/listings/${encodeURIComponent(listingId)}/deal-confirmation`, {
                    counterparty_id: isOwner
                        ? cleanBuyerId.trim() : sellerId,
                    final_price: clampOf(cleanPrice,
                        0, 1000000000000, 0),
                    consent_public: cleanConsent,
                });
            safeSet(setOpen, false);
            alertOf(tr("أُرسل طلب تأكيد السعر للطرف الآخر"));
        } catch (e) {
            alertOf(errOf(detailOf(e), tr("تعذر إرسال تأكيد السعر")));
        } finally { busyRef.current = false; safeSet(setBusy, false); }
    };
    const openOf = () => {
        if (user) safeSet(setOpen, true);
        else if (typeof onLogin === "function") { try { onLogin(); } catch { /* best-effort */ } }
        else navOf(navigation, "navigate", "Login");
    };
    // Resume-after-login reopens this exact modal (deal_confirm).
    const autoOpenedRef = useRef(false);
    useEffect(() => {
        if (autoOpen && user && !autoOpenedRef.current) {
            autoOpenedRef.current = true;
            safeSet(setOpen, true);
        }
    }, [autoOpen, user]);
    const toggleConsent = () => {
        try { setConsent((v) => v !== true); } catch { /* best-effort */ }
    };
    return (
        <>
            <TouchableOpacity style={s.actionBtn}
                accessibilityRole="button" accessibilityLabel={buttonText}
                onPress={openOf}>
                <BadgeCheck size={18} color={safeGet(colors, "primary")} />
                <Text style={s.actionText} accessibilityRole="text"
                    accessibilityLabel={buttonText}>{buttonText}</Text>
            </TouchableOpacity>
            <ActionModal visible={isOpen}
                onClose={() => safeSet(setOpen, false)}
                title={modalTitle} onSubmit={submit}
                busy={isBusy} submitLabel={submitLabel}>
                <Text style={s.body} accessibilityRole="text"
                    accessibilityLabel={bodyText}>{bodyText}</Text>
                {isOwner && (
                    <>
                        <Text style={s.label} accessibilityRole="text"
                            accessibilityLabel={buyerLabel}>
                            {buyerLabel}</Text>
                        <TextInput value={cleanBuyerId}
                            accessibilityRole="text"
                            accessibilityLabel={buyerLabel}
                            onChangeText={boundedSetter(setBuyerId, 128)}
                            style={s.input} />
                    </>
                )}
                <Text style={s.label} accessibilityRole="text"
                    accessibilityLabel={priceLabel}>{priceLabel}</Text>
                <TextInput value={cleanPrice}
                    onChangeText={boundedSetter(setPrice, 20)}
                    accessibilityRole="text" accessibilityLabel={priceLabel}
                    keyboardType="numeric" style={s.input} />
                <TouchableOpacity style={s.checkRow}
                    accessibilityRole="checkbox"
                    accessibilityLabel={consentLabel}
                    accessibilityState={{ checked: cleanConsent }}
                    onPress={toggleConsent}>
                    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{cleanConsent ? <SquareCheck size={22} color={palette.primaryText} /> : <Square size={22} color={palette.textMuted} />}</View>
                    <Text style={[s.body, { flex: 1 }]}
                        accessibilityRole="text"
                        accessibilityLabel={consentLabel}>
                        {consentLabel}
                    </Text>
                </TouchableOpacity>
            </ActionModal>
        </>
    );
}

export function AuctionRoomPanelMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const p = recOf(props);
    const listing = safeGet(p, "listing");
    const user = safeGet(p, "user");
    const isOwner = safeGet(p, "isOwner") === true;
    const navigation = safeGet(p, "navigation");
    // Active-list rows carry listing_id alongside id; never call the
    // room endpoints without a real listing id (idOf defaults to "0").
    // listingId is pre-encoded for direct use in the room paths below.
    const rawListingId = strOf(safeGet(listing, "listing_id"), 128).trim()
        || strOf(safeGet(listing, "id"), 128).trim();
    const listingId = rawListingId && rawListingId !== "0"
        ? encodeURIComponent(rawListingId) : "";
    const [room, setRoom] = useState(null);
    const [messages, setMessages] = useState([]);
    const [draft, setDraft] = useState("");
    const [busy, setBusy] = useState(false);
    const aliveRef = useRef(true);
    const busyRef = useRef(false);
    const isBusy = busy === true;
    const cleanDraft = strOf(draft, 300);
    const cleanRoom = recOf(room);
    const roomStatus = strOf(safeGet(cleanRoom, "status"), 32);
    const watchers = clampOf(safeGet(cleanRoom, "watchers"),
        0, 1000000000, 0);
    const roomTitle = strOf(safeGet(cleanRoom, "title"));
    const pinned = strOf(safeGet(cleanRoom, "pinned_message"), 300);
    const slowSeconds = clampOf(
        safeGet(cleanRoom, "slow_mode_seconds"), 0, 3600, 0);
    const cleanMessages = listOf(messages, 500, 500)
        .slice(-8).map((m, i) => {
            const r = recOf(m);
            return { id: strOf(safeGet(r, "id"), 128) || String(i),
                author: strOf(safeGet(r, "author_name"), 100),
                text: strOf(safeGet(r, "text"), 300) };
        });
    const load = useCallback(() => {
        if (!listingId) return;
        // Backgrounded app: no room poll / presence beat (web
        // parity: document.hidden guard; ChatScreen already
        // guards its polls with AppState this way).
        if (AppState.currentState !== "active") return;
        reqOf("get", `/auctions/${listingId}/room`).then((res) => {
            if (!aliveRef.current) return;
            const data = recOf(safeGet(res, "data"));
            safeSet(setRoom, recOf(safeGet(data, "room")));
            safeSet(setMessages,
                listOf(safeGet(data, "messages"), 500, 100));
        }).catch(() => {});
    }, [listingId]);
    useEffect(() => {
        aliveRef.current = true;
        if (!listingId) return () => { aliveRef.current = false; };
        load();
        const poll = callOf(setInterval, load, 30000); // web parity 30s room poll
        let beat = null;
        if (user) {
            const ping = () => {
                if (AppState.currentState !== "active") return;
                reqOf("post",
                    `/auctions/${listingId}/room/presence`, {})
                    .catch(() => {});
            };
            ping();
            beat = callOf(setInterval, ping, 45000); // web parity 45s presence
        }
        return () => {
            aliveRef.current = false;
            callOf(clearInterval, poll);
            if (beat) callOf(clearInterval, beat);
        };
    }, [load, user, listingId]);
    const send = async () => {
        if (!listingId) return;
        if (!user) { navOf(navigation, "navigate", "Login"); return; }
        if (!cleanDraft.trim() || busyRef.current) return;
        busyRef.current = true;
        safeSet(setBusy, true);
        try {
            await reqOf("post", `/auctions/${listingId}/room/messages`, {
                text: cleanDraft.trim().slice(0, 300),
            });
            safeSet(setDraft, "");
            load();
        } catch (e) {
            alertOf(errOf(detailOf(e), tr("تعذر إرسال الرسالة")));
        } finally { busyRef.current = false; safeSet(setBusy, false); }
    };
    const live = async (body) => {
        if (!listingId || busyRef.current) return;
        busyRef.current = true;
        safeSet(setBusy, true);
        try {
            await reqOf("post", `/auctions/${listingId}/room/live`,
                recOf(body));
            load();
        } catch (e) {
            alertOf(errOf(detailOf(e), tr("تعذر تحديث الغرفة")));
        } finally { busyRef.current = false; safeSet(setBusy, false); }
    };
    const isLive = roomStatus === "live";
    const titleText = tr("غرفة المزاد المباشر");
    const liveLine = (isLive ? tr("مباشر الآن") : tr("غير مباشر"))
        + " · " + watchers + " " + tr("مشاهد");
    const pinnedLine = pinned ? tr("مثبتة") + ": " + pinned : "";
    const noteText = tr("البث بالكاميرا غير مفعّل بعد — الغرفة للدردشة والمزايدة النصية حاليًا.");
    const draftPlaceholder = tr("اكتب في غرفة المزاد");
    const sendLabel = tr("إرسال");
    const startLabel = tr("بدء الغرفة المباشرة");
    const endLabel = tr("إنهاء الغرفة");
    const slowLabel = slowSeconds
        ? tr("إيقاف الوضع البطيء")
        : tr("تفعيل الوضع البطيء (١٠ ثوانٍ)");
    const pinLabel = tr("تثبيت النص المكتوب");
    return (
        <View style={s.card} accessibilityRole="text"
            accessibilityLabel={titleText}>
            <View style={s.titleRow}>
                <Radio size={18} color={safeGet(colors, "primary")} />
                <Text style={[s.title, { flex: 1 }]}
                    accessibilityRole="header"
                    accessibilityLabel={titleText}>
                    {titleText}</Text>
                <Text style={s.body} accessibilityRole="text"
                    accessibilityLabel={liveLine}>{liveLine}</Text>
            </View>
            {roomTitle ? <Text style={s.body} accessibilityRole="text"
                accessibilityLabel={roomTitle}>{roomTitle}</Text> : null}
            {pinnedLine ? (
                <Text style={s.body} accessibilityRole="text"
                    accessibilityLabel={pinnedLine}>{pinnedLine}</Text>
            ) : null}
            <Text style={s.body} accessibilityRole="text"
                accessibilityLabel={noteText}>{noteText}</Text>
            {cleanMessages.map((m) => (
                <Text key={m.id} style={s.body} accessibilityRole="text"
                    accessibilityLabel={m.author + ": " + m.text}>
                    {m.author}: {m.text}
                </Text>
            ))}
            <View style={s.sendRow}>
                <TextInput placeholderTextColor={palette.textMuted} value={cleanDraft}
                    onChangeText={boundedSetter(setDraft, 300)}
                    accessibilityRole="text"
                    accessibilityLabel={draftPlaceholder}
                    maxLength={300} style={[s.input, { flex: 1 }]}
                    placeholder={draftPlaceholder} />
                <TouchableOpacity style={s.sendBtn} disabled={isBusy}
                    accessibilityRole="button" accessibilityLabel={sendLabel}
                    accessibilityState={{ disabled: isBusy, busy: isBusy }}
                    onPress={send}>
                    <Send size={18} color={safeGet(colors, "primaryFg")} />
                </TouchableOpacity>
            </View>
            {isOwner && (
                <View style={s.ownerRow}>
                    {!isLive ? (
                        <TouchableOpacity style={s.smallBtn}
                            disabled={isBusy}
                            accessibilityRole="button"
                            accessibilityLabel={startLabel}
                            accessibilityState={{
                                disabled: isBusy, busy: isBusy }}
                            onPress={() => live({ action: "start" })}>
                            <Text style={s.smallBtnText}
                                accessibilityRole="text"
                                accessibilityLabel={startLabel}>
                                {startLabel}</Text>
                        </TouchableOpacity>
                    ) : (
                        <TouchableOpacity style={s.smallBtn}
                            disabled={isBusy}
                            accessibilityRole="button"
                            accessibilityLabel={endLabel}
                            accessibilityState={{
                                disabled: isBusy, busy: isBusy }}
                            onPress={() => live({ action: "end" })}>
                            <Text style={s.smallBtnText}
                                accessibilityRole="text"
                                accessibilityLabel={endLabel}>
                                {endLabel}</Text>
                        </TouchableOpacity>
                    )}
                    <TouchableOpacity style={s.smallBtn} disabled={isBusy}
                        accessibilityRole="button"
                        accessibilityLabel={slowLabel}
                        accessibilityState={{
                            disabled: isBusy, busy: isBusy }}
                        onPress={() => live({
                            action: "slow_mode",
                            slow_mode_seconds: slowSeconds ? 0 : 10 })}>
                        <Text style={s.smallBtnText}
                            accessibilityRole="text"
                            accessibilityLabel={slowLabel}>
                            {slowLabel}
                        </Text>
                    </TouchableOpacity>
                    {cleanDraft.trim() ? (
                        <TouchableOpacity style={s.smallBtn}
                            disabled={isBusy}
                            accessibilityRole="button"
                            accessibilityLabel={pinLabel}
                            accessibilityState={{
                                disabled: isBusy, busy: isBusy }}
                            onPress={() => live({
                                action: "pin",
                                pinned_message:
                                    cleanDraft.trim().slice(0, 300) })}>
                            <Pin size={16} color={safeGet(colors, "primary")} />
                            <Text style={s.smallBtnText}
                                accessibilityRole="text"
                                accessibilityLabel={pinLabel}>
                                {pinLabel}</Text>
                        </TouchableOpacity>
                    ) : null}
                </View>
            )}
        </View>
    );
}

export function AdjacentModeFieldMobile(props) { const { palette } = useThemeMode(); const s = makeStyles_s(palette);
    const tr = makeTr(hookI18n());
    const p = recOf(props);
    const form = recOf(safeGet(p, "form"));
    const setForm = safeGet(p, "setForm");
    const categories = safeGet(p, "categories");
    const category = strOf(safeGet(form, "category"), 64);
    const mode = strOf(safeGet(form, "listing_mode"), 32) || "standard";
    const barter = recOf(safeGet(form, "barter"));
    const rental = recOf(safeGet(form, "rental_terms"));
    const shortVideo = recOf(safeGet(form, "short_video"));
    const wantCategory = strOf(safeGet(barter, "want_category"), 64);
    const wantText = strOf(safeGet(barter, "want_text"), 200);
    const cashDifference = strOf(
        safeGet(barter, "cash_difference"), 32) || "none";
    const minDays = clampOf(safeGet(rental, "min_days"), 1, 365, 1);
    const maxDays = clampOf(safeGet(rental, "max_days"), 1, 3650, 30);
    const deposit = clampOf(safeGet(rental, "deposit_amount"),
        0, 1000000000000);
    const conditionPhotos = clampOf(
        safeGet(rental, "min_condition_photos"), 0, 50, 3);
    const videoEnabled = safeGet(shortVideo, "enabled") === true;
    const videoDuration = clampOf(
        safeGet(shortVideo, "duration_seconds"), 1, 60, 30);
    const cleanCategories = listOf(categories, 200, 50)
        .map((c) => {
            const r = recOf(c);
            const key = strOf(safeGet(r, "key"), 64);
            return { key,
                label: strOf(safeGet(r, "name_ar"), 100)
                    || strOf(safeGet(r, "name_en"), 100) || key };
        }).filter((c) => c.key && c.key !== "all");
    const updateForm = (patch) => {
        try {
            if (typeof setForm !== "function") return;
            const r = setForm((f) => {
                const base = spreadOf(f);
                const next = typeof patch === "function"
                    ? recOf(callOf(patch, base)) : recOf(patch);
                return { ...base, ...spreadOf(next) };
            });
            if (r && typeof r.catch === "function") r.catch(() => {});
        } catch { /* best-effort */ }
    };
    const setMode = (value) => updateForm((f) => ({
        listing_mode: value,
        barter: value === "barter"
            ? (Object.keys(recOf(safeGet(f, "barter"))).length
                ? recOf(safeGet(f, "barter"))
                : { want_category: "", want_text: "",
                    cash_difference: "none" })
            : safeGet(f, "barter"),
        rental_terms: value === "rental"
            ? (Object.keys(recOf(safeGet(f, "rental_terms"))).length
                ? recOf(safeGet(f, "rental_terms"))
                : { min_days: 1, max_days: 30,
                    min_condition_photos: 3 })
            : safeGet(f, "rental_terms"),
    }));
    const chip = (value, label, active, onPress) => (
        <TouchableOpacity key={value} onPress={onPress}
            accessibilityRole="button" accessibilityLabel={label}
            accessibilityState={{ selected: active === true }}
            style={[s.chip, active && s.chipActive]}>
            <Text style={[s.chipText, active && s.chipTextActive]}
                accessibilityRole="text" accessibilityLabel={label}>
                {label}</Text>
        </TouchableOpacity>
    );
    if (["jobs", "services", "auctions"].includes(category)) {
        return null;
    }
    const titleText = tr("نوع الإعلان");
    const wantCategoryLabel = tr("أريد بدلًا — الفئة");
    const wantTextLabel = tr("أريد بدلًا — الوصف");
    const wantPlaceholder = tr("مثال: دراجة هوائية بحالة ممتازة");
    const cashLabel = tr("فرق نقدي");
    const barterNote = tr("عندي: عنوان إعلانك وفئته. السعر تقديري اختياري للمقارنة فقط.");
    const minDaysLabel = tr("أقل مدة (أيام)");
    const maxDaysLabel = tr("أقصى مدة (أيام)");
    const depositLabel = tr("تأمين معلن (اختياري)");
    const photosLabel = tr("صور حالة مطلوبة");
    const rentalNote = tr("السعر الذي تدخله هو سعر اليوم. التأمين معلن فقط ويُتفق عليه خارج المنصة — لا نحجز أي مبلغ. أضف صور حالة بعدد كافٍ قبل النشر.");
    const videoLabel = tr("فيديو قصير (حتى ٩٠ ثانية) — يظهر في خلاصة الفيديوهات القصيرة");
    const durationLabel = tr("مدة الفيديو بالثواني");
    return (
        <View style={s.card} accessibilityRole="text"
            accessibilityLabel={titleText}>
            <Text style={s.title} accessibilityRole="header"
                accessibilityLabel={titleText}>{titleText}</Text>
            <View style={s.chipsRow}>
                {chip("standard", tr("بيع عادي"), mode === "standard",
                    () => setMode("standard"))}
                {chip("barter", tr("مقايضة — عندي / أريد بدلًا"),
                    mode === "barter", () => setMode("barter"))}
                {chip("rental", tr("إيجار باليوم"), mode === "rental",
                    () => setMode("rental"))}
            </View>
            {mode === "barter" && (
                <View>
                    <Text style={s.label} accessibilityRole="text"
                        accessibilityLabel={wantCategoryLabel}>
                        {wantCategoryLabel}</Text>
                    <ScrollView horizontal
                        showsHorizontalScrollIndicator={false}
                        contentContainerStyle={s.chipsRow}>
                        {cleanCategories.map((c) => chip(c.key, c.label,
                            wantCategory === c.key,
                            () => updateForm((f) => ({
                                barter: { ...spreadOf(
                                        safeGet(f, "barter")),
                                    want_category: c.key },
                            }))))}
                    </ScrollView>
                    <Text style={s.label} accessibilityRole="text"
                        accessibilityLabel={wantTextLabel}>
                        {wantTextLabel}</Text>
                    <TextInput placeholderTextColor={palette.textMuted} value={wantText}
                        maxLength={200}
                        accessibilityRole="text"
                        accessibilityLabel={wantTextLabel}
                        placeholder={wantPlaceholder}
                        onChangeText={(v) => updateForm((f) => ({
                            barter: { ...spreadOf(safeGet(f, "barter")),
                                want_text: strOf(v, 200) },
                        }))} style={s.input} />
                    <Text style={s.label} accessibilityRole="text"
                        accessibilityLabel={cashLabel}>{cashLabel}</Text>
                    <View style={s.chipsRow}>
                        {[["none", "بدون فرق نقدي"], // i18n-data: t() key
                          ["pay", "أدفع فرقًا"], // i18n-data: t() key
                          ["receive", "أستلم فرقًا"], // i18n-data: t() key
                          ["either", "حسب الاتفاق"]].map(([value, label]) => // i18n-data: t() key
                            chip(value, tr(label),
                                cashDifference === value,
                                () => updateForm((f) => ({
                                    barter: { ...spreadOf(
                                            safeGet(f, "barter")),
                                        cash_difference: value },
                                }))))}
                    </View>
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={barterNote}>{barterNote}</Text>
                </View>
            )}
            {mode === "rental" && (
                <View>
                    <Text style={s.label} accessibilityRole="text"
                        accessibilityLabel={minDaysLabel}>
                        {minDaysLabel}</Text>
                    <TextInput keyboardType="numeric"
                        accessibilityRole="text"
                        accessibilityLabel={minDaysLabel}
                        value={String(minDays)}
                        onChangeText={(v) => updateForm((f) => ({
                            rental_terms: { ...spreadOf(
                                    safeGet(f, "rental_terms")),
                                min_days: clampOf(v, 1, 365, 1) },
                        }))} style={s.input} />
                    <Text style={s.label} accessibilityRole="text"
                        accessibilityLabel={maxDaysLabel}>
                        {maxDaysLabel}</Text>
                    <TextInput keyboardType="numeric"
                        accessibilityRole="text"
                        accessibilityLabel={maxDaysLabel}
                        value={String(maxDays)}
                        onChangeText={(v) => updateForm((f) => ({
                            rental_terms: { ...spreadOf(
                                    safeGet(f, "rental_terms")),
                                max_days: clampOf(v, 1, 3650, 30) },
                        }))} style={s.input} />
                    <Text style={s.label} accessibilityRole="text"
                        accessibilityLabel={depositLabel}>
                        {depositLabel}</Text>
                    <TextInput keyboardType="numeric"
                        accessibilityRole="text"
                        accessibilityLabel={depositLabel}
                        value={deposit != null ? String(deposit) : ""}
                        onChangeText={(v) => updateForm((f) => ({
                            rental_terms: { ...spreadOf(
                                    safeGet(f, "rental_terms")),
                                deposit_amount: strOf(v, 20) === ""
                                    ? null
                                    : clampOf(v, 0, 1000000000000) },
                        }))} style={s.input} />
                    <Text style={s.label} accessibilityRole="text"
                        accessibilityLabel={photosLabel}>
                        {photosLabel}</Text>
                    <TextInput keyboardType="numeric"
                        accessibilityRole="text"
                        accessibilityLabel={photosLabel}
                        value={String(conditionPhotos)}
                        onChangeText={(v) => updateForm((f) => ({
                            rental_terms: { ...spreadOf(
                                    safeGet(f, "rental_terms")),
                                min_condition_photos:
                                    clampOf(v, 0, 50, 3) },
                        }))} style={s.input} />
                    <Text style={s.body} accessibilityRole="text"
                        accessibilityLabel={rentalNote}>{rentalNote}</Text>
                </View>
            )}
            <TouchableOpacity style={s.checkRow}
                accessibilityRole="checkbox"
                accessibilityLabel={videoLabel}
                accessibilityState={{ checked: videoEnabled }}
                onPress={() => updateForm((f) => {
                    const sv = recOf(safeGet(f, "short_video"));
                    return {
                        short_video: safeGet(sv, "enabled") === true
                            ? null
                            : { enabled: true,
                                duration_seconds: clampOf(
                                    safeGet(sv, "duration_seconds"),
                                    1, 60, 30) },
                    };
                })}>
                <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{videoEnabled ? <SquareCheck size={22} color={palette.primaryText} /> : <Square size={22} color={palette.textMuted} />}</View>
                <Text style={[s.body, { flex: 1 }]}
                    accessibilityRole="text"
                    accessibilityLabel={videoLabel}>
                    {videoLabel}
                </Text>
            </TouchableOpacity>
            {videoEnabled && (
                <View>
                    <Text style={s.label} accessibilityRole="text"
                        accessibilityLabel={durationLabel}>
                        {durationLabel}</Text>
                    <TextInput keyboardType="numeric"
                        accessibilityRole="text"
                        accessibilityLabel={durationLabel}
                        value={String(videoDuration)}
                        onChangeText={(v) => updateForm((f) => ({
                            short_video: { ...spreadOf(
                                    safeGet(f, "short_video")),
                                duration_seconds:
                                    clampOf(v, 1, 60, 30) },
                        }))} style={s.input} />
                </View>
            )}
        </View>
    );
}

const makeStyles_s = (palette) => StyleSheet.create({
    badge: {
        flexDirection: "row", alignItems: "center", gap: 4,
        backgroundColor: safeGet(colors, "primary"), borderRadius: safeGet(radius, "full"),
        paddingHorizontal: 8, paddingVertical: 3,
    },
    badgeText: { color: safeGet(colors, "primaryFg"), fontSize: 12, fontWeight: "700" },
    card: {
        backgroundColor: safeGet(colors, "surface"), borderWidth: 1,
        borderColor: safeGet(colors, "border"), borderRadius: safeGet(radius, "lg"),
        padding: 14, marginTop: 12,
    },
    titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    title: { fontSize: 16, fontWeight: "700", color: safeGet(colors, "text") },
    body: { fontSize: 14, color: safeGet(colors, "textMuted"), marginTop: 4 },
    label: {
        fontSize: 14, fontWeight: "700", color: safeGet(colors, "text"),
        marginTop: 10, marginBottom: 4,
    },
    input: {
        backgroundColor: safeGet(colors, "surfaceElevated"), borderWidth: 1,
        borderColor: safeGet(colors, "border"), borderRadius: safeGet(radius, "md"),
        paddingHorizontal: 12, paddingVertical: 10, color: safeGet(colors, "text"),
    },
    actionBtn: {
        flexDirection: "row", alignItems: "center", justifyContent: "center",
        gap: 6, backgroundColor: safeGet(colors, "surfaceElevated"),
        borderRadius: safeGet(radius, "md"), paddingVertical: 12, marginTop: 8,
        minHeight: 48,
    },
    actionText: { fontSize: 14, fontWeight: "700", color: safeGet(colors, "text") },
    overlay: {
        flex: 1, backgroundColor: palette.mediaOverlay,
        justifyContent: "flex-end",
    },
    sheet: {
        backgroundColor: safeGet(colors, "surface"), borderTopLeftRadius: 20,
        borderTopRightRadius: 20, padding: 16, maxHeight: "88%",
    },
    primaryBtn: {
        backgroundColor: safeGet(colors, "primary"), borderRadius: safeGet(radius, "md"),
        paddingVertical: 13, alignItems: "center", marginTop: 12,
        minHeight: 48,
    },
    primaryBtnText: {
        color: safeGet(colors, "primaryFg"), fontSize: 16, fontWeight: "700",
    },
    checkRow: { minHeight: 44, justifyContent: "center",
        flexDirection: "row", alignItems: "center", gap: 8,
        paddingVertical: 8,
    },
    checkMark: { fontSize: 18, color: safeGet(colors, "primary") },
    chipsRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingVertical: 8 },
    chip: {
        borderWidth: 1, borderColor: safeGet(colors, "border"),
        borderRadius: safeGet(radius, "full"), paddingHorizontal: 12,
        paddingVertical: 8, minHeight: 48, justifyContent: "center",
    },
    chipActive: { backgroundColor: safeGet(colors, "primary"), borderColor: safeGet(colors, "primary") },
    chipText: { fontSize: 14, fontWeight: "700", color: safeGet(colors, "text") },
    chipTextActive: { color: safeGet(colors, "primaryFg") },
    sendRow: { flexDirection: "row", gap: 8, marginTop: 10 },
    sendBtn: {
        backgroundColor: safeGet(colors, "primary"), borderRadius: safeGet(radius, "md"),
        paddingHorizontal: 14, justifyContent: "center", minHeight: 48,
    },
    ownerRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 },
    smallBtn: {
        flexDirection: "row", alignItems: "center", gap: 4,
        borderWidth: 1, borderColor: safeGet(colors, "border"),
        borderRadius: safeGet(radius, "full"), paddingHorizontal: 12,
        paddingVertical: 8, minHeight: 48,
    },
    smallBtnText: { fontSize: 12, fontWeight: "700", color: safeGet(colors, "text") },
});
