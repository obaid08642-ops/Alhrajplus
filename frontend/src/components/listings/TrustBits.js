import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
    ShieldCheck, ShieldAlert, TriangleAlert, CalendarClock,
    MapPin, X,
} from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import {
    DEFECT_LABELS, RISK_LEVEL_LABELS, RISK_REASON_LABELS,
    SAFETY_TIP_LABELS, defectCodesFor, labelOf, percentileScopeKey,
} from "@/lib/trust";

// Batch 4 slice B trust UI. Honesty law throughout: seller-declared
// is labelled declared/unverified, percentile renders only a real
// gated block with sample/scope/date, risk copy never accuses and
// never invents per-reason points.

const cardCls = "bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]";
const inputCls = "w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm font-arabic-body text-[var(--text)]";

// ---- post/edit: defect declaration step ---------------------------

export function DisclosureField({ category, declaration, onChange, error }) {
    const status = declaration?.status || "";
    const items = Array.isArray(declaration?.items)
        ? declaration.items : [];
    const codes = defectCodesFor(category);
    const toggle = (code) => {
        const has = items.some((i) => i.code === code);
        const next = has
            ? items.filter((i) => i.code !== code)
            : [...items, { code, note: "" }];
        onChange({ status: "has_defects", items: next });
    };
    const setNote = (code, note) => onChange({
        status: "has_defects",
        items: items.map((i) => (i.code === code ? { ...i, note } : i)),
    });
    const radio = (value, label, testid) => (
        <button type="button" data-testid={testid}
            aria-pressed={status === value}
            onClick={() => onChange(value === "none_declared"
                ? { status: value, items: [] }
                : { status: value, items })}
            className={`flex-1 px-3 py-2.5 rounded-xl border text-sm font-arabic font-bold transition-colors ${status === value
                ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]"
                : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}>
            {label}
        </button>
    );
    return (
        <section data-testid="disclosure-field"
            className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-3">
            <div>
                <h3 className="font-arabic font-bold text-sm text-[var(--text)] flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-[var(--primary)]" />
                    {tr("الإفصاح عن العيوب")}
                </h3>
                <p className="text-[11px] font-arabic-body text-[var(--text-muted)] mt-1">
                    {tr("إجابتك تظهر للمشترين كما كتبتها — إفصاح البائع، غير موثّق من المنصة. الصدق هنا يبني ثقة ويقلل النزاعات.")}
                </p>
            </div>
            <div className="flex gap-2">
                {radio("none_declared", tr("لا عيوب مُعلنة"), "disclosure-none")}
                {radio("has_defects", tr("يوجد عيوب مُعلنة"), "disclosure-has")}
            </div>
            {status === "has_defects" && (
                <div className="space-y-2">
                    <div className="flex flex-wrap gap-1.5">
                        {codes.map((code) => {
                            const active = items.some((i) => i.code === code);
                            return (
                                <button key={code} type="button"
                                    data-testid={`defect-${code}`}
                                    aria-pressed={active}
                                    onClick={() => toggle(code)}
                                    className={`px-2.5 py-1.5 rounded-full border text-xs font-arabic font-bold transition-colors ${active
                                        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/50"
                                        : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}>
                                    {tr(DEFECT_LABELS[code])}
                                </button>
                            );
                        })}
                    </div>
                    {items.map((item) => (
                        <label key={item.code} className="block">
                            <span className="text-[11px] font-arabic-body text-[var(--text-muted)]">
                                {tr(DEFECT_LABELS[item.code])}
                                {item.code === "other" ? " *" : ""}
                            </span>
                            <input aria-label={tr("تفصيل قصير (اختياري) — سيظهر للمشترين")} data-testid={`defect-note-${item.code}`}
                                value={item.note || ""} maxLength={300}
                                onChange={(e) => setNote(item.code, e.target.value)}
                                placeholder={tr("تفصيل قصير (اختياري) — سيظهر للمشترين")}
                                className={inputCls} />
                        </label>
                    ))}
                </div>
            )}
            {error && (
                <p data-testid="disclosure-error" role="alert"
                    className="text-xs font-arabic-body font-bold text-[var(--danger)]">
                    {error}
                </p>
            )}
        </section>
    );
}

// ---- post/edit: optional masked identifier ------------------------

export function IdentifierField({ kind, value, onChange, existingMasked, onClearExisting }) {
    if (!kind) return null;
    const label = kind === "imei"
        ? tr("رقم IMEI (مُدخل من البائع) — اختياري")
        : tr("رقم الهيكل/الشاسيه (مُدخل من البائع) — اختياري");
    return (
        <section data-testid={`identifier-field-${kind}`}
            className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
            <label className="block">
                <span className="font-arabic font-bold text-sm text-[var(--text)]">
                    {label}
                </span>
                <input data-testid={`identifier-input-${kind}`}
                    value={value || ""} dir="ltr"
                    inputMode={kind === "imei" ? "numeric" : "text"}
                    maxLength={kind === "imei" ? 20 : 17}
                    onChange={(e) => onChange(e.target.value)}
                    placeholder={kind === "imei" ? "15" : "17"}
                    className={`${inputCls} mt-1 text-left`} />
            </label>
            {existingMasked && !value && (
                <p className="text-[11px] font-arabic-body text-[var(--text-muted)] flex flex-wrap items-center gap-2">
                    <span>
                        {tr("المُعلن حاليًا")}:{" "}
                        <span dir="ltr" className="font-latin">{existingMasked}</span>
                        {" — "}{tr("اتركه فارغًا للإبقاء عليه، أو اكتب رقمًا جديدًا لاستبداله.")}
                    </span>
                    <button type="button" data-testid="identifier-clear"
                        onClick={onClearExisting}
                        className="font-bold text-[var(--danger)] hover:underline">
                        {tr("حذف الرقم المُعلن")}
                    </button>
                </p>
            )}
            <p className="text-[11px] font-arabic-body text-[var(--text-muted)]">
                {tr("يُحفظ مقنّعًا فقط (لا يُخزَّن الرقم الكامل) ويظهر للمشترين مقنّعًا مع وسم «غير موثّق من المنصة». يساعد على كشف إعادة استخدام الرقم في إعلانات أخرى.")}
            </p>
        </section>
    );
}

// ---- post/edit: pre-publish risk preview --------------------------

export function RiskPreviewPanel({ draft, countryCode }) {
    const [result, setResult] = useState(null);
    const seqRef = useRef(0);
    const draftKey = JSON.stringify(draft || {});
    const ready = Boolean(draft?.category);

    useEffect(() => {
        if (!ready) { setResult(null); return undefined; }
        const seq = ++seqRef.current;
        const tid = setTimeout(() => {
            let body;
            try { body = JSON.parse(draftKey); } catch (_) { return; }
            api.post("/listings/risk-preview",
                { ...body, country_code: countryCode || undefined })
                .then(({ data }) => {
                    if (seqRef.current === seq) setResult(data || null);
                })
                .catch(() => {
                    // Advisory only: a failed preview never blocks
                    // posting and never shows a scary error.
                    if (seqRef.current === seq) setResult(null);
                });
        }, 700);
        return () => clearTimeout(tid);
    }, [draftKey, countryCode, ready]);

    if (!result) return null;
    const levelKey = labelOf(RISK_LEVEL_LABELS, result.level);
    const reasons = (Array.isArray(result.reasons) ? result.reasons : [])
        .map((r) => labelOf(RISK_REASON_LABELS, r?.code)).filter(Boolean);
    const tone = result.level === "high"
        ? "border-amber-500/50 bg-amber-500/5"
        : "border-[var(--border)] bg-[var(--surface)]";
    return (
        <div data-testid="risk-preview-panel"
            className={`mt-3 rounded-2xl border p-3 space-y-2 ${tone}`}>
            <div className="flex flex-wrap items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-[var(--primary)] shrink-0" />
                <span className="font-arabic font-bold text-sm text-[var(--text)]">
                    {tr("فحص الثقة قبل النشر")}
                </span>
                {levelKey && (
                    <span data-testid="risk-level"
                        className="text-xs font-arabic font-bold text-[var(--text-muted)]">
                        {tr(levelKey)}
                    </span>
                )}
            </div>
            {reasons.length > 0 ? (
                <ul className="space-y-1">
                    {reasons.map((key) => (
                        <li key={key}
                            className="text-[11px] font-arabic-body text-[var(--text)] flex gap-1.5">
                            <TriangleAlert className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400 mt-px" />
                            {tr(key)}
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="text-[11px] font-arabic-body text-[var(--text-muted)]">
                    {tr("لا ملاحظات ثقة على إعلانك حتى الآن.")}
                </p>
            )}
            {result.routes_to_review && (
                <p data-testid="risk-review-note"
                    className="text-[11px] font-arabic-body font-bold text-amber-700 dark:text-amber-300">
                    {tr("قد يحتاج إعلانك مراجعة يدوية قبل النشر — عدّل النقاط أعلاه لتسريع النشر. المراجعة ليست رفضًا.")}
                </p>
            )}
        </div>
    );
}

// ---- detail: disclosure + identifiers + percentile ----------------

export function DisclosureBlock({ disclosure }) {
    if (!disclosure || disclosure.status === "not_required") return null;
    const items = Array.isArray(disclosure.items) ? disclosure.items : [];
    return (
        <section data-testid="disclosure-block" className={cardCls}>
            <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-1 flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-[var(--primary)]" />
                {tr("الإفصاح عن العيوب")}
            </h2>
            <p className="text-[11px] font-arabic-body text-[var(--text-muted)] mb-3">
                {tr("إفصاح البائع — غير موثّق من المنصة")}
            </p>
            {disclosure.status === "not_declared" && (
                <p data-testid="disclosure-not-declared"
                    className="text-sm font-arabic-body font-bold text-amber-700 dark:text-amber-300">
                    {tr("لم يُفصح البائع عن العيوب — اسأله عن حالة السلعة قبل الشراء.")}
                </p>
            )}
            {disclosure.status === "none_declared" && (
                <p data-testid="disclosure-none-declared"
                    className="text-sm font-arabic-body text-[var(--text)]">
                    {tr("صرّح البائع أنه لا توجد عيوب مُعلنة.")}
                </p>
            )}
            {disclosure.status === "has_defects" && (
                <ul className="space-y-2">
                    {items.map((item) => {
                        const key = labelOf(DEFECT_LABELS, item.code);
                        return (
                            <li key={item.code}
                                className="flex flex-wrap items-baseline gap-2 text-sm font-arabic-body">
                                <span className="inline-flex px-2.5 py-1 rounded-full bg-amber-500/10 border border-amber-500/40 text-amber-700 dark:text-amber-300 text-xs font-bold">
                                    {key ? tr(key) : item.code}
                                </span>
                                {item.note && (
                                    <span className="text-[var(--text)]">{item.note}</span>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}
        </section>
    );
}

export function IdentifiersBlock({ identifiers }) {
    const rows = ["imei", "vin"]
        .filter((kind) => identifiers?.[kind]?.masked)
        .map((kind) => ({ kind, ...identifiers[kind] }));
    if (!rows.length) return null;
    return (
        <section data-testid="identifiers-block" className={cardCls}>
            <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-3">
                {tr("أرقام مُعلنة من البائع")}
            </h2>
            <ul className="space-y-2">
                {rows.map((row) => (
                    <li key={row.kind}
                        className="flex flex-wrap items-center gap-2 text-sm font-arabic-body">
                        <span className="font-bold text-[var(--text)]">
                            {row.kind === "imei"
                                ? tr("رقم IMEI (مُدخل من البائع)")
                                : tr("رقم الهيكل/الشاسيه (مُدخل من البائع)")}
                        </span>
                        <span dir="ltr" className="font-latin text-[var(--text)]">
                            {row.masked}
                        </span>
                        <span className="text-[11px] text-[var(--text-muted)]">
                            {tr("غير موثّق من المنصة")}
                        </span>
                    </li>
                ))}
            </ul>
            <p className="text-[11px] font-arabic-body text-[var(--text-muted)] mt-2">
                {tr("قارن الرقم الكامل على السلعة وأوراقها عند المعاينة قبل أي دفع.")}
            </p>
        </section>
    );
}

export function PricePercentileBadge({ block }) {
    if (!block || typeof block.cheaper_than_pct !== "number"
        || !block.samples) return null;
    const pct = Math.round(block.cheaper_than_pct);
    const scope = tr(percentileScopeKey(block.scope));
    const computed = block.computed_at
        ? new Date(block.computed_at) : null;
    const dateText = computed && !Number.isNaN(computed.getTime())
        ? computed.toLocaleDateString() : "";
    const body = (
        <>
            <p className="text-sm font-arabic font-bold">
                {tr("أقل من {pct}٪ من مشابهات {scope}")
                    .replace("{pct}", String(pct))
                    .replace("{scope}", scope)}
            </p>
            <p className="text-[11px] font-arabic-body opacity-80">
                {tr("بناءً على {samples} إعلانًا مشابهًا")
                    .replace("{samples}", String(block.samples))}
                {dateText ? ` · ${tr("حُسب في")} ${dateText}` : ""}
            </p>
            {block.warning && (
                <p data-testid="price-percentile-warning"
                    className="text-xs font-arabic-body font-bold mt-1 flex items-center gap-1.5">
                    <TriangleAlert className="w-4 h-4 shrink-0" />
                    {tr("سعر أقل بكثير من السوق — تحقق جيدًا قبل أي تحويل")}
                </p>
            )}
        </>
    );
    const cls = block.warning
        ? "block rounded-2xl border border-amber-500/60 bg-amber-500/10 text-amber-800 dark:text-amber-200 p-3"
        : "block rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] text-[var(--text)] p-3";
    return block.warning ? (
        <Link to="/safety" data-testid="price-percentile-badge" className={cls}>
            {body}
        </Link>
    ) : (
        <div data-testid="price-percentile-badge" className={cls}>{body}</div>
    );
}

// ---- viewings ------------------------------------------------------

export function SafetyTipsList({ tips }) {
    const rows = (Array.isArray(tips) ? tips : [])
        .map((tip) => labelOf(SAFETY_TIP_LABELS, tip?.code || tip))
        .filter(Boolean);
    const shown = rows.length ? rows : Object.values(SAFETY_TIP_LABELS);
    return (
        <ul data-testid="safety-tips" className="space-y-1.5">
            {shown.map((key) => (
                <li key={key}
                    className="text-xs font-arabic-body text-[var(--text)] flex gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-[var(--primary)] mt-px" />
                    {tr(key)}
                </li>
            ))}
        </ul>
    );
}

export function ViewingProposeDialog({ listing, countryCode, conversationId, onClose, onDone }) {
    const [when, setWhen] = useState("");
    const [place, setPlace] = useState("");
    const [note, setNote] = useState("");
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState("");
    const [tips, setTips] = useState(null);

    useEffect(() => {
        api.get("/viewings/safety-tips",
            { params: { country_code: countryCode || undefined } })
            .then(({ data }) => setTips(data?.tips || null))
            .catch(() => setTips(null));
    }, [countryCode]);

    const submit = async () => {
        setErr("");
        const at = when ? new Date(when) : null;
        if (!at || Number.isNaN(at.getTime())
            || at.getTime() < Date.now() + 30 * 60 * 1000) {
            setErr(tr("اختر موعدًا بعد 30 دقيقة على الأقل من الآن"));
            return;
        }
        if (place.trim().length < 3) {
            setErr(tr("اكتب اسم مكان عام للمقابلة"));
            return;
        }
        setBusy(true);
        try {
            await api.post("/viewings", {
                listing_id: listing.id,
                proposed_at: at.toISOString(),
                place_name: place.trim(),
                note: note.trim() || undefined,
                conversation_id: conversationId || undefined,
                country_code: countryCode || undefined,
            });
            onDone?.();
            onClose?.();
        } catch (e) {
            setErr(formatApiError(e.response?.data?.detail)
                || tr("تعذر إرسال اقتراح المعاينة"));
        } finally { setBusy(false); }
    };

    return (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-3"
            role="dialog" aria-modal="true" data-testid="viewing-dialog">
            <div className="bg-[var(--surface)] rounded-3xl border border-[var(--border)] w-full max-w-lg max-h-[90vh] overflow-y-auto p-4 sm:p-6 space-y-3">
                <div className="flex items-start justify-between gap-2">
                    <h2 className="font-arabic font-black text-lg text-[var(--text)] flex items-center gap-2">
                        <CalendarClock className="w-5 h-5 text-[var(--primary)]" />
                        {tr("موعد معاينة آمن")}
                    </h2>
                    <button type="button" onClick={onClose} aria-label={tr("إغلاق")}
                        className="p-1.5 rounded-full bg-[var(--surface-elevated)] text-[var(--text-muted)]">
                        <X className="w-4 h-4" />
                    </button>
                </div>
                <p className="text-xs font-arabic-body text-[var(--text-muted)]">
                    {tr("اقترح موعدًا ومكانًا عامًا لمعاينة السلعة. لا دفع ولا تحويل عبر المنصة — المعاينة أولًا.")}
                </p>
                <label className="block">
                    <span className="text-xs font-arabic font-bold text-[var(--text)]">
                        {tr("موعد المعاينة")}
                    </span>
                    <input type="datetime-local" data-testid="viewing-when"
                        value={when} onChange={(e) => setWhen(e.target.value)}
                        className={`${inputCls} mt-1`} />
                </label>
                <label className="block">
                    <span className="text-xs font-arabic font-bold text-[var(--text)] flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5" />
                        {tr("مكان عام للمقابلة")}
                    </span>
                    <input aria-label={tr("اسم مكان عام فقط — لا تكتب عنوان منزلك")} data-testid="viewing-place" value={place}
                        maxLength={120}
                        onChange={(e) => setPlace(e.target.value)}
                        placeholder={tr("اسم مكان عام فقط — لا تكتب عنوان منزلك")}
                        className={`${inputCls} mt-1`} />
                </label>
                <label className="block">
                    <span className="text-xs font-arabic font-bold text-[var(--text)]">
                        {tr("ملاحظة (اختياري)")}
                    </span>
                    <input data-testid="viewing-note" value={note}
                        maxLength={500}
                        onChange={(e) => setNote(e.target.value)}
                        className={`${inputCls} mt-1`} />
                </label>
                <SafetyTipsList tips={tips} />
                <Link to="/safety"
                    className="text-xs font-arabic font-bold text-[var(--primary)] hover:underline">
                    {tr("مركز السلامة")}
                </Link>
                {err && (
                    <p role="alert" data-testid="viewing-error"
                        className="text-xs font-arabic-body font-bold text-[var(--danger)]">
                        {err}
                    </p>
                )}
                <button type="button" data-testid="viewing-submit"
                    disabled={busy} onClick={submit}
                    className="w-full py-3 rounded-2xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-black text-sm disabled:opacity-50">
                    {busy ? tr("جاري الإرسال...") : tr("اقترح موعد معاينة")}
                </button>
            </div>
        </div>
    );
}
