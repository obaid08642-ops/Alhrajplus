// Adjacent bits (final sweep A): mobile mirror of web
// components/listings/AdjacentBits.js — mode badge, detail blocks
// (vacation/reserved/barter/rental/confirmed price), reserve /
// rental / bundle / deal-confirmation modals and the live auction
// room panel. No payments anywhere; agreements are offline.
import { useCallback, useEffect, useRef, useState } from "react";
import {
    View, Text, TextInput, TouchableOpacity, StyleSheet, Modal,
    ScrollView, ActivityIndicator, Alert,
} from "react-native";
import {
    Repeat, CalendarDays, Lock, Palmtree, BadgeCheck, X, Send,
    Pin, Radio,
} from "lucide-react-native";
import api, { formatApiError } from "../api";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
import {
    CASH_DIFFERENCE_LABELS, MODE_LABELS, bundleTotals, isReserved,
    labelOf, modeOf, rentalDays,
} from "../adjacent";

export function ModeBadgeMobile({ listing }) {
    const { t } = useI18n();
    const mode = modeOf(listing);
    if (mode === "standard" && !isReserved(listing)) return null;
    const label = isReserved(listing)
        ? t("محجوز") : t(labelOf(MODE_LABELS, mode) || "");
    if (!label) return null;
    return (
        <View style={s.badge}>
            {mode === "barter"
                ? <Repeat size={11} color={colors.primaryFg} />
                : mode === "rental"
                    ? <CalendarDays size={11} color={colors.primaryFg} />
                    : <Lock size={11} color={colors.primaryFg} />}
            <Text style={s.badgeText}>{label}</Text>
        </View>
    );
}

export function AdjacentDetailBlocksMobile({ listing }) {
    const { t } = useI18n();
    if (!listing) return null;
    const mode = modeOf(listing);
    const vac = listing.seller_vacation;
    const reserved = isReserved(listing);
    const confirmed = listing.confirmed_sold_price;
    if (!vac && !reserved && mode === "standard" && !confirmed) {
        return null;
    }
    return (
        <View>
            {vac && (
                <View style={s.card}>
                    <View style={s.titleRow}>
                        <Palmtree size={16} color={colors.primary} />
                        <Text style={s.title}>{t("البائع في إجازة")}</Text>
                    </View>
                    <Text style={s.body}>
                        {vac.message || t("سيرد عند عودته")}
                        {vac.ends_at
                            ? ` · ${t("يعود")}: ${new Date(vac.ends_at).toLocaleDateString()}`
                            : ""}
                    </Text>
                </View>
            )}
            {reserved && (
                <View style={s.card}>
                    <View style={s.titleRow}>
                        <Lock size={16} color={colors.primary} />
                        <Text style={s.title}>
                            {t("محجوز مؤقتًا لمشترٍ آخر")}</Text>
                    </View>
                    <Text style={s.body}>
                        {listing.reservation?.expires_at
                            ? `${t("ينتهي الحجز")}: ${new Date(listing.reservation.expires_at).toLocaleString()}`
                            : t("قد يتحرر قريبًا")}
                    </Text>
                </View>
            )}
            {mode === "barter" && listing.barter && (
                <View style={s.card}>
                    <View style={s.titleRow}>
                        <Repeat size={16} color={colors.primary} />
                        <Text style={s.title}>{t("مقايضة")}</Text>
                    </View>
                    <Text style={s.body}>
                        {t("عندي")}: {listing.barter.have_text || listing.title}
                    </Text>
                    <Text style={s.body}>
                        {t("أريد بدلًا")}: {listing.barter.want_text}
                    </Text>
                    <Text style={s.body}>
                        {t("فرق نقدي")}: {t(labelOf(
                            CASH_DIFFERENCE_LABELS,
                            listing.barter.cash_difference) || "")}
                    </Text>
                </View>
            )}
            {mode === "rental" && listing.rental_terms && (
                <View style={s.card}>
                    <View style={s.titleRow}>
                        <CalendarDays size={16} color={colors.primary} />
                        <Text style={s.title}>{t("إيجار باليوم")}</Text>
                    </View>
                    <Text style={s.body}>
                        {t("السعر لليوم الواحد")}
                        {` · ${listing.rental_terms.min_days}–${listing.rental_terms.max_days} ${t("يوم")}`}
                    </Text>
                    {listing.rental_terms.deposit_amount ? (
                        <Text style={s.body}>
                            {t("تأمين معلن")}: {Number(listing.rental_terms.deposit_amount).toLocaleString()}
                            {" — "}{t("يُتفق عليه خارج المنصة، لا نحجز أي مبلغ")}
                        </Text>
                    ) : null}
                    <Text style={s.body}>
                        {t("التسليم والإرجاع موثّقان بصور حالة من الطرفين")}
                        {listing.rental_terms.id_check_at_handover_declared
                            ? ` · ${t("يطلب المالك إثبات هوية عند التسليم (لا تُرفع للمنصة)")}`
                            : ""}
                    </Text>
                </View>
            )}
            {confirmed && (
                <View style={s.card}>
                    <View style={s.titleRow}>
                        <BadgeCheck size={16} color={colors.primary} />
                        <Text style={s.title}>
                            {t("سعر بيع مؤكد من الطرفين")}</Text>
                    </View>
                    <Text style={s.body}>
                        {Number(confirmed.final_price).toLocaleString()}
                        {" "}{confirmed.currency_code || ""}
                    </Text>
                </View>
            )}
        </View>
    );
}

function ActionModal({ visible, title, onClose, children, onSubmit,
                       submitLabel, busy }) {
    return (
        <Modal visible={visible} transparent animationType="slide"
            onRequestClose={onClose}>
            <View style={s.overlay}>
                <View style={s.sheet}>
                    <View style={s.titleRow}>
                        <Text style={[s.title, { flex: 1 }]}>{title}</Text>
                        <TouchableOpacity onPress={onClose}
                            accessibilityLabel="close">
                            <X size={20} color={colors.text} />
                        </TouchableOpacity>
                    </View>
                    <ScrollView>{children}</ScrollView>
                    <TouchableOpacity style={s.primaryBtn}
                        disabled={busy} onPress={onSubmit}>
                        {busy
                            ? <ActivityIndicator color={colors.primaryFg} />
                            : <Text style={s.primaryBtnText}>
                                {submitLabel}</Text>}
                    </TouchableOpacity>
                </View>
            </View>
        </Modal>
    );
}

export function ReserveActionMobile({ listing, user, navigation }) {
    const { t } = useI18n();
    const [open, setOpen] = useState(false);
    const [hours, setHours] = useState("24");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const submit = async () => {
        setBusy(true);
        try {
            await api.post(`/listings/${listing.id}/reserve-request`, {
                hold_hours: Number(hours), message,
            });
            setOpen(false);
            Alert.alert(t("أُرسل طلب الحجز للبائع"));
        } catch (e) {
            Alert.alert(formatApiError(e.response?.data?.detail)
                || t("تعذر إرسال طلب الحجز"));
        } finally { setBusy(false); }
    };
    return (
        <>
            <TouchableOpacity style={s.actionBtn}
                onPress={() => (user ? setOpen(true)
                    : navigation.navigate("Login"))}>
                <Lock size={16} color={colors.primary} />
                <Text style={s.actionText}>{t("اطلب حجز الإعلان")}</Text>
            </TouchableOpacity>
            <ActionModal visible={open} onClose={() => setOpen(false)}
                title={t("طلب حجز مؤقت")} onSubmit={submit} busy={busy}
                submitLabel={t("إرسال طلب الحجز")}>
                <Text style={s.body}>
                    {t("إذا قبل البائع يُحجز الإعلان لك وحده حتى انتهاء المدة. لا دفع عبر المنصة.")}
                </Text>
                <Text style={s.label}>{t("مدة الحجز (ساعات)")}</Text>
                <TextInput value={hours} onChangeText={setHours}
                    keyboardType="numeric" style={s.input} />
                <Text style={s.label}>{t("رسالة للبائع (اختياري)")}</Text>
                <TextInput value={message} onChangeText={setMessage}
                    maxLength={300} multiline style={s.input} />
            </ActionModal>
        </>
    );
}

export function RentalActionMobile({ listing, user, navigation }) {
    const { t } = useI18n();
    const [open, setOpen] = useState(false);
    const [start, setStart] = useState("");
    const [end, setEnd] = useState("");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const days = rentalDays(start, end);
    const total = days && listing.price
        ? Math.round(days * Number(listing.price) * 100) / 100 : null;
    const submit = async () => {
        setBusy(true);
        try {
            await api.post(`/listings/${listing.id}/rental-requests`, {
                start_date: start, end_date: end, message,
            });
            setOpen(false);
            Alert.alert(t("أُرسل طلب الإيجار للمالك"));
        } catch (e) {
            Alert.alert(formatApiError(e.response?.data?.detail)
                || t("تعذر إرسال طلب الإيجار"));
        } finally { setBusy(false); }
    };
    return (
        <>
            <TouchableOpacity style={s.actionBtn}
                onPress={() => (user ? setOpen(true)
                    : navigation.navigate("Login"))}>
                <CalendarDays size={16} color={colors.primary} />
                <Text style={s.actionText}>{t("اطلب الإيجار")}</Text>
            </TouchableOpacity>
            <ActionModal visible={open} onClose={() => setOpen(false)}
                title={t("طلب إيجار باليوم")} onSubmit={submit}
                busy={busy} submitLabel={t("إرسال طلب الإيجار")}>
                <Text style={s.label}>{t("من تاريخ (YYYY-MM-DD)")}</Text>
                <TextInput value={start} onChangeText={setStart}
                    placeholder="2026-12-20" style={s.input} />
                <Text style={s.label}>{t("إلى تاريخ (YYYY-MM-DD)")}</Text>
                <TextInput value={end} onChangeText={setEnd}
                    placeholder="2026-12-22" style={s.input} />
                {total != null && (
                    <Text style={s.body}>
                        {days} {t("يوم")} · {t("الإجمالي التقديري")}: {total.toLocaleString()}
                        {" — "}{t("الدفع والتأمين خارج المنصة")}
                    </Text>
                )}
                <Text style={s.label}>{t("رسالة للمالك (اختياري)")}</Text>
                <TextInput value={message} onChangeText={setMessage}
                    maxLength={300} multiline style={s.input} />
            </ActionModal>
        </>
    );
}

export function BundleActionMobile({ listing, user, navigation }) {
    const { t } = useI18n();
    const [open, setOpen] = useState(false);
    const [rows, setRows] = useState(null);
    const [selected, setSelected] = useState(() => new Set([listing.id]));
    const [discount, setDiscount] = useState("10");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (!open || rows) return;
        api.get(`/sellers/${listing.user_id}/listings`, {
            params: { limit: 20 },
        }).then(({ data }) => {
            setRows((data?.items || []).filter((row) => row.price > 1
                && (!row.listing_mode || row.listing_mode === "standard")
                && row.reservation?.status !== "reserved"));
        }).catch(() => setRows([]));
    }, [open, rows, listing.user_id]);
    const chosen = (rows || []).filter((row) => selected.has(row.id));
    const totals = bundleTotals(chosen.map((row) => row.price),
        Number(discount));
    const submit = async () => {
        setBusy(true);
        try {
            await api.post("/bundle-offers", {
                listing_ids: [...selected],
                discount_percent: Number(discount),
                message,
                client_bundle_id: `mob-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
            });
            setOpen(false);
            Alert.alert(t("أُرسل عرض الحزمة للبائع"));
        } catch (e) {
            Alert.alert(formatApiError(e.response?.data?.detail)
                || t("تعذر إرسال عرض الحزمة"));
        } finally { setBusy(false); }
    };
    const toggle = (id) => setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });
    return (
        <>
            <TouchableOpacity style={s.actionBtn}
                onPress={() => (user ? setOpen(true)
                    : navigation.navigate("Login"))}>
                <Text style={s.actionText}>
                    {t("اشترِ حزمة بخصم من هذا البائع")}</Text>
            </TouchableOpacity>
            <ActionModal visible={open} onClose={() => setOpen(false)}
                title={t("عرض حزمة بخصم")} onSubmit={submit} busy={busy}
                submitLabel={t("إرسال عرض الحزمة")}>
                <Text style={s.body}>
                    {t("اختر ٢–١٠ إعلانات من نفس البائع واقترح نسبة خصم. الدفع خارج المنصة عند الاتفاق.")}
                </Text>
                {rows === null
                    ? <ActivityIndicator color={colors.primary} />
                    : rows.map((row) => (
                        <TouchableOpacity key={row.id}
                            onPress={() => toggle(row.id)}
                            style={s.checkRow}>
                            <Text style={s.checkMark}>
                                {selected.has(row.id) ? "☑" : "☐"}</Text>
                            <Text style={[s.body, { flex: 1 }]}>
                                {row.title}</Text>
                            <Text style={s.body}>
                                {Number(row.price).toLocaleString()}</Text>
                        </TouchableOpacity>
                    ))}
                <Text style={s.label}>{t("نسبة الخصم المقترحة ٪")}</Text>
                <TextInput value={discount} onChangeText={setDiscount}
                    keyboardType="numeric" style={s.input} />
                {totals && (
                    <Text style={s.body}>
                        {t("المجموع قبل الخصم")}: {totals.subtotal.toLocaleString()}
                        {" · "}{t("الإجمالي بعد الخصم")}: {totals.total.toLocaleString()}
                    </Text>
                )}
                <Text style={s.label}>{t("رسالة للبائع (اختياري)")}</Text>
                <TextInput value={message} onChangeText={setMessage}
                    maxLength={300} multiline style={s.input} />
            </ActionModal>
        </>
    );
}

export function DealConfirmActionMobile({ listing, user, isOwner,
                                          navigation }) {
    const { t } = useI18n();
    const [open, setOpen] = useState(false);
    const [price, setPrice] = useState(
        listing.price ? String(listing.price) : "");
    const [buyerId, setBuyerId] = useState("");
    const [consent, setConsent] = useState(true);
    const [busy, setBusy] = useState(false);
    const submit = async () => {
        setBusy(true);
        try {
            await api.post(`/listings/${listing.id}/deal-confirmation`, {
                counterparty_id: isOwner ? buyerId.trim()
                    : listing.user_id,
                final_price: Number(price),
                consent_public: consent,
            });
            setOpen(false);
            Alert.alert(t("أُرسل طلب تأكيد السعر للطرف الآخر"));
        } catch (e) {
            Alert.alert(formatApiError(e.response?.data?.detail)
                || t("تعذر إرسال تأكيد السعر"));
        } finally { setBusy(false); }
    };
    return (
        <>
            <TouchableOpacity style={s.actionBtn}
                onPress={() => (user ? setOpen(true)
                    : navigation.navigate("Login"))}>
                <BadgeCheck size={16} color={colors.primary} />
                <Text style={s.actionText}>
                    {t("تأكيد سعر البيع النهائي")}</Text>
            </TouchableOpacity>
            <ActionModal visible={open} onClose={() => setOpen(false)}
                title={t("تأكيد سعر الصفقة")} onSubmit={submit}
                busy={busy} submitLabel={t("إرسال التأكيد")}>
                <Text style={s.body}>
                    {t("يُسجَّل السعر فقط إذا أكّده الطرفان بنفس الرقم. يساعد سجل الأسعار المؤكدة المشترين على معرفة الأسعار الحقيقية.")}
                </Text>
                {isOwner && (
                    <>
                        <Text style={s.label}>{t("معرّف المشتري")}</Text>
                        <TextInput value={buyerId}
                            onChangeText={setBuyerId} style={s.input} />
                    </>
                )}
                <Text style={s.label}>{t("السعر النهائي")}</Text>
                <TextInput value={price} onChangeText={setPrice}
                    keyboardType="numeric" style={s.input} />
                <TouchableOpacity style={s.checkRow}
                    onPress={() => setConsent((v) => !v)}>
                    <Text style={s.checkMark}>{consent ? "☑" : "☐"}</Text>
                    <Text style={[s.body, { flex: 1 }]}>
                        {t("أوافق على عرض السعر المؤكد علنًا على الإعلان")}
                    </Text>
                </TouchableOpacity>
            </ActionModal>
        </>
    );
}

export function AuctionRoomPanelMobile({ listing, user, isOwner,
                                         navigation }) {
    const { t } = useI18n();
    const [room, setRoom] = useState(null);
    const [messages, setMessages] = useState([]);
    const [draft, setDraft] = useState("");
    const [busy, setBusy] = useState(false);
    const aliveRef = useRef(true);
    const load = useCallback(() => {
        api.get(`/auctions/${listing.id}/room`).then(({ data }) => {
            if (!aliveRef.current) return;
            setRoom(data?.room || null);
            setMessages(data?.messages || []);
        }).catch(() => {});
    }, [listing.id]);
    useEffect(() => {
        aliveRef.current = true;
        load();
        const poll = setInterval(load, 15000);
        let beat = null;
        if (user) {
            const ping = () => api.post(
                `/auctions/${listing.id}/room/presence`, {})
                .catch(() => {});
            ping();
            beat = setInterval(ping, 30000);
        }
        return () => {
            aliveRef.current = false;
            clearInterval(poll);
            if (beat) clearInterval(beat);
        };
    }, [load, user, listing.id]);
    const send = async () => {
        if (!user) { navigation.navigate("Login"); return; }
        if (!draft.trim()) return;
        setBusy(true);
        try {
            await api.post(`/auctions/${listing.id}/room/messages`, {
                text: draft.trim(),
            });
            setDraft("");
            load();
        } catch (e) {
            Alert.alert(formatApiError(e.response?.data?.detail)
                || t("تعذر إرسال الرسالة"));
        } finally { setBusy(false); }
    };
    const live = async (body) => {
        setBusy(true);
        try {
            await api.post(`/auctions/${listing.id}/room/live`, body);
            load();
        } catch (e) {
            Alert.alert(formatApiError(e.response?.data?.detail)
                || t("تعذر تحديث الغرفة"));
        } finally { setBusy(false); }
    };
    const isLive = room?.status === "live";
    return (
        <View style={s.card}>
            <View style={s.titleRow}>
                <Radio size={16} color={colors.primary} />
                <Text style={[s.title, { flex: 1 }]}>
                    {t("غرفة المزاد المباشر")}</Text>
                <Text style={s.body}>
                    {isLive ? t("مباشر الآن") : t("غير مباشر")}
                    {" · "}{room?.watchers ?? 0} {t("مشاهد")}
                </Text>
            </View>
            {room?.title ? <Text style={s.body}>{room.title}</Text> : null}
            {room?.pinned_message ? (
                <Text style={s.body}>
                    {t("مثبتة")}: {room.pinned_message}</Text>
            ) : null}
            <Text style={s.body}>
                {t("البث بالكاميرا غير مفعّل بعد — الغرفة للدردشة والمزايدة النصية حاليًا.")}
            </Text>
            {messages.slice(-8).map((m) => (
                <Text key={m.id} style={s.body}>
                    {m.author_name}: {m.text}
                </Text>
            ))}
            <View style={s.sendRow}>
                <TextInput value={draft} onChangeText={setDraft}
                    maxLength={300} style={[s.input, { flex: 1 }]}
                    placeholder={t("اكتب في غرفة المزاد")} />
                <TouchableOpacity style={s.sendBtn} disabled={busy}
                    onPress={send} accessibilityLabel={t("إرسال")}>
                    <Send size={16} color={colors.primaryFg} />
                </TouchableOpacity>
            </View>
            {isOwner && (
                <View style={s.ownerRow}>
                    {!isLive ? (
                        <TouchableOpacity style={s.smallBtn}
                            disabled={busy}
                            onPress={() => live({ action: "start" })}>
                            <Text style={s.smallBtnText}>
                                {t("بدء الغرفة المباشرة")}</Text>
                        </TouchableOpacity>
                    ) : (
                        <TouchableOpacity style={s.smallBtn}
                            disabled={busy}
                            onPress={() => live({ action: "end" })}>
                            <Text style={s.smallBtnText}>
                                {t("إنهاء الغرفة")}</Text>
                        </TouchableOpacity>
                    )}
                    <TouchableOpacity style={s.smallBtn} disabled={busy}
                        onPress={() => live({
                            action: "slow_mode",
                            slow_mode_seconds:
                                room?.slow_mode_seconds ? 0 : 10 })}>
                        <Text style={s.smallBtnText}>
                            {room?.slow_mode_seconds
                                ? t("إيقاف الوضع البطيء")
                                : t("تفعيل الوضع البطيء (١٠ ثوانٍ)")}
                        </Text>
                    </TouchableOpacity>
                    {draft.trim() ? (
                        <TouchableOpacity style={s.smallBtn}
                            disabled={busy}
                            onPress={() => live({
                                action: "pin",
                                pinned_message: draft.trim() })}>
                            <Pin size={13} color={colors.primary} />
                            <Text style={s.smallBtnText}>
                                {t("تثبيت النص المكتوب")}</Text>
                        </TouchableOpacity>
                    ) : null}
                </View>
            )}
        </View>
    );
}

export function AdjacentModeFieldMobile({ form, setForm, categories }) {
    const { t } = useI18n();
    if (["jobs", "services", "auctions"].includes(form.category)) {
        return null;
    }
    const mode = form.listing_mode || "standard";
    const setMode = (value) => setForm((f) => ({
        ...f, listing_mode: value,
        barter: value === "barter"
            ? (f.barter || { want_category: "", want_text: "",
                             cash_difference: "none" }) : f.barter,
        rental_terms: value === "rental"
            ? (f.rental_terms || { min_days: 1, max_days: 30,
                                   min_condition_photos: 3 })
            : f.rental_terms,
    }));
    const chip = (value, label, active, onPress) => (
        <TouchableOpacity key={value} onPress={onPress}
            style={[s.chip, active && s.chipActive]}>
            <Text style={[s.chipText, active && s.chipTextActive]}>
                {label}</Text>
        </TouchableOpacity>
    );
    return (
        <View style={s.card}>
            <Text style={s.title}>{t("نوع الإعلان")}</Text>
            <View style={s.chipsRow}>
                {chip("standard", t("بيع عادي"), mode === "standard",
                    () => setMode("standard"))}
                {chip("barter", t("مقايضة — عندي / أريد بدلًا"),
                    mode === "barter", () => setMode("barter"))}
                {chip("rental", t("إيجار باليوم"), mode === "rental",
                    () => setMode("rental"))}
            </View>
            {mode === "barter" && (
                <View>
                    <Text style={s.label}>{t("أريد بدلًا — الفئة")}</Text>
                    <ScrollView horizontal
                        showsHorizontalScrollIndicator={false}
                        contentContainerStyle={s.chipsRow}>
                        {(categories || [])
                            .filter((c) => c.key !== "all")
                            .map((c) => chip(c.key,
                                c.name_ar || c.name_en || c.key,
                                form.barter?.want_category === c.key,
                                () => setForm((f) => ({
                                    ...f,
                                    barter: { ...f.barter,
                                              want_category: c.key },
                                }))))}
                    </ScrollView>
                    <Text style={s.label}>{t("أريد بدلًا — الوصف")}</Text>
                    <TextInput value={form.barter?.want_text || ""}
                        maxLength={200}
                        placeholder={t("مثال: دراجة هوائية بحالة ممتازة")}
                        onChangeText={(v) => setForm((f) => ({
                            ...f, barter: { ...f.barter, want_text: v },
                        }))} style={s.input} />
                    <Text style={s.label}>{t("فرق نقدي")}</Text>
                    <View style={s.chipsRow}>
                        {[["none", "بدون فرق نقدي"], // i18n-data: t() key
                          ["pay", "أدفع فرقًا"], // i18n-data: t() key
                          ["receive", "أستلم فرقًا"], // i18n-data: t() key
                          ["either", "حسب الاتفاق"]].map(([value, label]) => // i18n-data: t() key
                            chip(value, t(label),
                                (form.barter?.cash_difference || "none")
                                    === value,
                                () => setForm((f) => ({
                                    ...f,
                                    barter: { ...f.barter,
                                              cash_difference: value },
                                }))))}
                    </View>
                    <Text style={s.body}>
                        {t("عندي: عنوان إعلانك وفئته. السعر تقديري اختياري للمقارنة فقط.")}
                    </Text>
                </View>
            )}
            {mode === "rental" && (
                <View>
                    <Text style={s.label}>{t("أقل مدة (أيام)")}</Text>
                    <TextInput keyboardType="numeric"
                        value={String(form.rental_terms?.min_days ?? 1)}
                        onChangeText={(v) => setForm((f) => ({
                            ...f, rental_terms: { ...f.rental_terms,
                                min_days: Number(v) || 1 },
                        }))} style={s.input} />
                    <Text style={s.label}>{t("أقصى مدة (أيام)")}</Text>
                    <TextInput keyboardType="numeric"
                        value={String(form.rental_terms?.max_days ?? 30)}
                        onChangeText={(v) => setForm((f) => ({
                            ...f, rental_terms: { ...f.rental_terms,
                                max_days: Number(v) || 30 },
                        }))} style={s.input} />
                    <Text style={s.label}>
                        {t("تأمين معلن (اختياري)")}</Text>
                    <TextInput keyboardType="numeric"
                        value={form.rental_terms?.deposit_amount != null
                            ? String(form.rental_terms.deposit_amount) : ""}
                        onChangeText={(v) => setForm((f) => ({
                            ...f, rental_terms: { ...f.rental_terms,
                                deposit_amount: v === "" ? null
                                    : Number(v) },
                        }))} style={s.input} />
                    <Text style={s.label}>{t("صور حالة مطلوبة")}</Text>
                    <TextInput keyboardType="numeric"
                        value={String(
                            form.rental_terms?.min_condition_photos ?? 3)}
                        onChangeText={(v) => setForm((f) => ({
                            ...f, rental_terms: { ...f.rental_terms,
                                min_condition_photos: Number(v) || 3 },
                        }))} style={s.input} />
                    <Text style={s.body}>
                        {t("السعر الذي تدخله هو سعر اليوم. التأمين معلن فقط ويُتفق عليه خارج المنصة — لا نحجز أي مبلغ. أضف صور حالة بعدد كافٍ قبل النشر.")}
                    </Text>
                </View>
            )}
            <TouchableOpacity style={s.checkRow}
                onPress={() => setForm((f) => ({
                    ...f,
                    short_video: f.short_video?.enabled ? null
                        : { enabled: true,
                            duration_seconds:
                                f.short_video?.duration_seconds || 30 },
                }))}>
                <Text style={s.checkMark}>
                    {form.short_video?.enabled ? "☑" : "☐"}</Text>
                <Text style={[s.body, { flex: 1 }]}>
                    {t("فيديو قصير (حتى ٩٠ ثانية) — يظهر في خلاصة الفيديوهات القصيرة")}
                </Text>
            </TouchableOpacity>
            {form.short_video?.enabled && (
                <View>
                    <Text style={s.label}>
                        {t("مدة الفيديو بالثواني")}</Text>
                    <TextInput keyboardType="numeric"
                        value={String(
                            form.short_video.duration_seconds ?? 30)}
                        onChangeText={(v) => setForm((f) => ({
                            ...f, short_video: { ...f.short_video,
                                duration_seconds: Number(v) || 30 },
                        }))} style={s.input} />
                </View>
            )}
        </View>
    );
}

const s = StyleSheet.create({
    badge: {
        flexDirection: "row", alignItems: "center", gap: 4,
        backgroundColor: colors.primary, borderRadius: radius.full,
        paddingHorizontal: 8, paddingVertical: 3,
    },
    badgeText: { color: colors.primaryFg, fontSize: 11, fontWeight: "800" },
    card: {
        backgroundColor: colors.surface, borderWidth: 1,
        borderColor: colors.border, borderRadius: radius.lg,
        padding: 14, marginTop: 12,
    },
    titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    title: { fontSize: 15, fontWeight: "900", color: colors.text },
    body: { fontSize: 13, color: colors.textMuted, marginTop: 4 },
    label: {
        fontSize: 13, fontWeight: "800", color: colors.text,
        marginTop: 10, marginBottom: 4,
    },
    input: {
        backgroundColor: colors.surfaceElevated, borderWidth: 1,
        borderColor: colors.border, borderRadius: radius.md,
        paddingHorizontal: 12, paddingVertical: 10, color: colors.text,
    },
    actionBtn: {
        flexDirection: "row", alignItems: "center", justifyContent: "center",
        gap: 6, backgroundColor: colors.surfaceElevated,
        borderRadius: radius.md, paddingVertical: 12, marginTop: 8,
        minHeight: 44,
    },
    actionText: { fontSize: 14, fontWeight: "800", color: colors.text },
    overlay: {
        flex: 1, backgroundColor: "rgba(0,0,0,0.45)",
        justifyContent: "flex-end",
    },
    sheet: {
        backgroundColor: colors.surface, borderTopLeftRadius: 20,
        borderTopRightRadius: 20, padding: 16, maxHeight: "88%",
    },
    primaryBtn: {
        backgroundColor: colors.primary, borderRadius: radius.md,
        paddingVertical: 13, alignItems: "center", marginTop: 12,
        minHeight: 48,
    },
    primaryBtnText: {
        color: colors.primaryFg, fontSize: 15, fontWeight: "900",
    },
    checkRow: {
        flexDirection: "row", alignItems: "center", gap: 8,
        paddingVertical: 8,
    },
    checkMark: { fontSize: 18, color: colors.primary },
    chipsRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingVertical: 8 },
    chip: {
        borderWidth: 1, borderColor: colors.border,
        borderRadius: radius.full, paddingHorizontal: 12,
        paddingVertical: 8, minHeight: 40, justifyContent: "center",
    },
    chipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
    chipText: { fontSize: 13, fontWeight: "800", color: colors.text },
    chipTextActive: { color: colors.primaryFg },
    sendRow: { flexDirection: "row", gap: 8, marginTop: 10 },
    sendBtn: {
        backgroundColor: colors.primary, borderRadius: radius.md,
        paddingHorizontal: 14, justifyContent: "center", minHeight: 44,
    },
    ownerRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 },
    smallBtn: {
        flexDirection: "row", alignItems: "center", gap: 4,
        borderWidth: 1, borderColor: colors.border,
        borderRadius: radius.full, paddingHorizontal: 12,
        paddingVertical: 8, minHeight: 40,
    },
    smallBtnText: { fontSize: 12, fontWeight: "800", color: colors.text },
});
