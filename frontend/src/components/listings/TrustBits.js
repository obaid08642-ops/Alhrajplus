import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../../components/ui";
import api, { formatApiError } from "@/lib/api";
import { toast } from "sonner";
import { tr } from "@/contexts/I18nContext";
import useFocusTrap from "@/hooks/useFocusTrap";
import {
    DEFECT_LABELS, SAFETY_TIP_LABELS, defectCodesFor, labelOf,
    percentileScopeKey, riskPreviewState,
    SAFE_MEETING_CHECKLIST_CODES, safeMeetingChecked, safeMeetingToggle,
} from "@/lib/trust";

// Batch 4 slice B trust UI. Honesty law throughout: seller-declared
// is labelled declared/unverified, percentile renders only a real
// gated block with sample/scope/date, risk copy never accuses and
// never invents per-reason points.

// Malformed-payload guards: disclosure/identifier/percentile blocks
// and dialog props are not trusted shapes; null rows and object text
// crash React render, NaN/Infinity must not render as percentages,
// and a circular draft must not crash JSON.stringify in render.
const isRecord=(v)=>Boolean(v)&&typeof v==="object"&&!Array.isArray(v);
const safeText=(v,cap)=>{const t=typeof v==="string"?v:(typeof v==="number"&&Number.isFinite(v)?String(v):"");return t.slice(0,cap);};
const safeId=(v)=>safeText(v,128).trim();
const clampNum=(v,lo,hi)=>{const n=typeof v==="string"&&v.trim()?Number(v):v;
    return typeof n==="number"&&Number.isFinite(n)?Math.min(hi,Math.max(lo,n)):null;};
const errText=(err,fb)=>{let t="";try{t=formatApiError(err?.response?.data?.detail);}catch(_){t="";}
    return typeof t==="string"&&t.trim()?t.slice(0,300):fb;};
const normDisclosureItems=(rows)=>{
    if(!Array.isArray(rows))return[];
    const out=[];const seen=new Set();
    for(const i of rows.slice(0,100)){
        if(!isRecord(i))continue;
        const code=safeText(i.code,64).trim();
        if(!code||seen.has(code))continue;
        seen.add(code);
        out.push({code,note:safeText(i.note,300)});
        if(out.length>=20)break;
    }
    return out;};
const normIdentifiers=(identifiers)=>{
    if(!isRecord(identifiers))return[];
    const out=[];
    for(const kind of ["imei","vin"]){
        const row=identifiers[kind];
        if(!isRecord(row))continue;
        const masked=safeText(row.masked,64).trim();
        if(masked)out.push({kind,masked});
    }
    return out;};
const normPercentile=(block)=>{
    if(!isRecord(block))return null;
    const pct=clampNum(block.cheaper_than_pct,0,100);
    const rawSamples=typeof block.samples==="string"
        &&block.samples.trim()?Number(block.samples):block.samples;
    if(typeof rawSamples!=="number"||!Number.isFinite(rawSamples)
        ||rawSamples<1)return null;
    const samples=Math.min(1000000000,rawSamples);
    if(pct===null)return null;
    return {pct:Math.round(pct),samples:Math.floor(samples),
        scope:safeText(block.scope,64),
        computed_at:(typeof block.computed_at==="string"
            ||typeof block.computed_at==="number")
            ?block.computed_at:null,
        warning:block.warning===true};};
const normKeys=(keys,cap)=>{
    const out=[];const seen=new Set();
    for(const k of keys){
        if(typeof k!=="string"||!k||seen.has(k))continue;
        seen.add(k);out.push(k);
        if(out.length>=cap)break;
    }
    return out;};
const safeDraftKey=(draft)=>{
    try{return JSON.stringify(isRecord(draft)?draft:{});}
    catch(_){return "{}";}};

const cardCls = "bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]";
const inputCls = "w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 py-2 text-sm font-arabic-body text-[var(--text)] min-h-12";

// ---- post/edit: defect declaration step ---------------------------

export function DisclosureField({ category, declaration, onChange, error }) {
    const status = safeText(declaration?.status, 32);
    const items = normDisclosureItems(declaration?.items);
    const emit = typeof onChange === "function" ? onChange : () => {};
    const errMsg = safeText(error, 300);
    const codes = (Array.isArray(defectCodesFor(category))
        ? defectCodesFor(category) : [])
        .filter((c) => typeof c === "string" && c).slice(0, 40);
    const toggle = (code) => {
        const has = items.some((i) => i.code === code);
        const next = has
            ? items.filter((i) => i.code !== code)
            : [...items, { code, note: "" }];
        emit({ status: "has_defects", items: next });
    };
    const setNote = (code, note) => emit({
        status: "has_defects",
        items: items.map((i) => (i.code === code ? { ...i, note } : i)),
    });
    const radio = (value, label, testid) => (
        <button type="button" data-testid={testid}
            aria-pressed={status === value}
            onClick={() => emit(value === "none_declared"
                ? { status: value, items: [] }
                : { status: value, items })}
            className={`flex-1 px-3 py-2.5 rounded-xl border text-sm font-arabic font-bold transition-colors min-h-12 ${status === value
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
                    <Icon name="shield" className="w-4 h-4 text-[var(--primary-text)]" />
                    {tr("الإفصاح عن العيوب")}
                </h3>
                <p className="text-xs font-arabic-body text-[var(--text-muted)] mt-1">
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
                                    className={`px-3 py-1.5 rounded-full border text-xs font-arabic font-bold transition-colors min-h-12 ${active
                                        ? "bg-[var(--warning)]/15 text-[var(--warning)] border-[var(--warning)]/50"
                                        : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}>
                                    {tr(DEFECT_LABELS[code])}
                                </button>
                            );
                        })}
                    </div>
                    {items.map((item) => (
                        <label key={item.code} className="block">
                            <span className="text-xs font-arabic-body text-[var(--text-muted)]">
                                {tr(DEFECT_LABELS[item.code])}
                                {item.code === "other" ? " *" : ""}
                            </span>
                            <input aria-label={tr("تفصيل قصير (اختياري) — سيظهر للمشترين")} data-testid={`defect-note-${item.code}`}
                                value={item.note} maxLength={300}
                                onChange={(e) => setNote(item.code, e.target.value)}
                                placeholder={tr("تفصيل قصير (اختياري) — سيظهر للمشترين")}
                                className={inputCls} />
                        </label>
                    ))}
                </div>
            )}
            {errMsg && (
                <p data-testid="disclosure-error" role="alert"
                    className="text-xs font-arabic-body font-bold text-[var(--danger)]">
                    {errMsg}
                </p>
            )}
        </section>
    );
}

// ---- post/edit: optional masked identifier ------------------------

export function IdentifierField({ kind, value, onChange, existingMasked, onClearExisting }) {
    if (kind !== "imei" && kind !== "vin") return null;
    const safeValue = safeText(value, 32);
    const masked = safeText(existingMasked, 64).trim();
    const emit = typeof onChange === "function" ? onChange : () => {};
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
                    value={safeValue} dir="ltr"
                    inputMode={kind === "imei" ? "numeric" : "text"}
                    maxLength={kind === "imei" ? 20 : 17}
                    onChange={(e) => emit(e.target.value)}
                    placeholder={kind === "imei" ? "15" : "17"}
                    className={`${inputCls} mt-1 text-left`} />
            </label>
            {masked && !safeValue && (
                <p className="text-xs font-arabic-body text-[var(--text-muted)] flex flex-wrap items-center gap-2">
                    <span>
                        {tr("المُعلن حاليًا")}:{" "}
                        <span dir="ltr" className="font-latin">{masked}</span>
                        {" — "}{tr("اتركه فارغًا للإبقاء عليه، أو اكتب رقمًا جديدًا لاستبداله.")}
                    </span>
                    <button type="button" data-testid="identifier-clear"
                        onClick={typeof onClearExisting === "function"
                            ? onClearExisting : undefined}
                        className="font-bold text-[var(--danger)] hover:underline min-h-12 px-2">
                        {tr("حذف الرقم المُعلن")}
                    </button>
                </p>
            )}
            <p className="text-xs font-arabic-body text-[var(--text-muted)]">
                {tr("يُحفظ مقنّعًا فقط (لا يُخزَّن الرقم الكامل) ويظهر للمشترين مقنّعًا مع وسم «غير موثّق من المنصة». يساعد على كشف إعادة استخدام الرقم في إعلانات أخرى.")}
            </p>
        </section>
    );
}

// ---- post/edit: pre-publish risk preview --------------------------

export function RiskPreviewPanel({ draft, countryCode }) {
    const [result, setResult] = useState(null);
    const seqRef = useRef(0);
    const draftKey = safeDraftKey(draft);
    const ready = Boolean(safeText(draft?.category, 64).trim());

    useEffect(() => {
        if (!ready) { setResult(null); return undefined; }
        setResult(null);
        const seq = ++seqRef.current;
        const tid = setTimeout(() => {
            let body;
            try { body = JSON.parse(draftKey); } catch (_) { return; }
            api.post("/listings/risk-preview",
                { ...body, country_code:
                    safeText(countryCode, 8).trim() || undefined })
                .then(({ data }) => {
                    if (seqRef.current === seq) {
                        setResult(isRecord(data) ? data : null);
                    }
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
    const state = riskPreviewState(result);
    if (!state) return null;
    const { levelKey, reasons } = state;
    const tone = state.scored && result.level === "high"
        ? "border-[var(--warning)]/50 bg-[var(--warning)]/5"
        : "border-[var(--border)] bg-[var(--surface)]";
    return (
        <div data-testid="risk-preview-panel"
            className={`mt-3 rounded-2xl border p-3 space-y-2 ${tone}`}>
            <div className="flex flex-wrap items-center gap-2">
                <Icon name="shieldAlert" className="w-4 h-4 text-[var(--primary-text)] shrink-0" />
                <span className="font-arabic font-bold text-sm text-[var(--text)]">
                    {tr("فحص الثقة قبل النشر")}
                </span>
                {levelKey ? (
                    <span data-testid="risk-level"
                        className="text-xs font-arabic font-bold text-[var(--text-muted)]">
                        {tr(levelKey)}
                    </span>
                ) : (
                    <span data-testid="risk-level-unknown"
                        className="text-xs font-arabic font-bold text-[var(--text-muted)]">
                        {tr("بانتظار الفحص")}
                    </span>
                )}
            </div>
            {reasons.length > 0 && (
                <ul className="space-y-1">
                    {reasons.map((key) => (
                        <li key={key}
                            className="text-xs font-arabic-body text-[var(--text)] flex gap-1.5">
                            <Icon name="triangleAlert" className="w-3.5 h-3.5 shrink-0 text-[var(--warning)] mt-px" />
                            {tr(key)}
                        </li>
                    ))}
                </ul>
            )}
            {state.clean && (
                <p data-testid="risk-clean-note"
                    className="text-[11px] font-arabic-body text-[var(--text-muted)]">
                    {tr("لا ملاحظات ثقة على إعلانك حتى الآن.")}
                </p>
            )}
            {state.unknown && (
                <p data-testid="risk-unknown-note"
                    className="text-[11px] font-arabic-body text-[var(--text-muted)]">
                    {tr("لم يُنفذ فحص بعد")}
                </p>
            )}
            {state.routesToReview && (
                <p data-testid="risk-review-note"
                    className="text-xs font-arabic-body font-bold text-[var(--warning)] ">
                    {tr("قد يحتاج إعلانك مراجعة يدوية قبل النشر — عدّل النقاط أعلاه لتسريع النشر. المراجعة ليست رفضًا.")}
                </p>
            )}
        </div>
    );
}

// ---- detail: disclosure + identifiers + percentile ----------------

export function DisclosureBlock({ disclosure }) {
    if (!isRecord(disclosure)
        || !["not_declared", "none_declared", "has_defects"]
            .includes(disclosure.status)) return null;
    const items = normDisclosureItems(disclosure.items);
    return (
        <section data-testid="disclosure-block" className={cardCls}>
            <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-1 flex items-center gap-2">
                <Icon name="shield" className="w-5 h-5 text-[var(--primary-text)]" />
                {tr("الإفصاح عن العيوب")}
            </h2>
            <p className="text-xs font-arabic-body text-[var(--text-muted)] mb-3">
                {tr("إفصاح البائع — غير موثّق من المنصة")}
            </p>
            {disclosure.status === "not_declared" && (
                <p data-testid="disclosure-not-declared"
                    className="text-sm font-arabic-body font-bold text-[var(--warning)] ">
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
                                <span className="inline-flex px-2.5 py-1 rounded-full bg-[var(--warning)]/10 border border-[var(--warning)]/40 text-[var(--warning)] text-xs font-bold">
                                    {key ? tr(key) : safeText(item.code, 64)}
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
    const rows = normIdentifiers(identifiers);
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
                        <span className="text-xs text-[var(--text-muted)]">
                            {tr("غير موثّق من المنصة")}
                        </span>
                    </li>
                ))}
            </ul>
            <p className="text-xs font-arabic-body text-[var(--text-muted)] mt-2">
                {tr("قارن الرقم الكامل على السلعة وأوراقها عند المعاينة قبل أي دفع.")}
            </p>
        </section>
    );
}

export function PricePercentileBadge({ block }) {
    const norm = normPercentile(block);
    if (!norm) return null;
    const pct = norm.pct;
    const scope = tr(percentileScopeKey(norm.scope));
    const computed = norm.computed_at
        ? new Date(norm.computed_at) : null;
    const dateText = computed && !Number.isNaN(computed.getTime())
        ? computed.toLocaleDateString() : "";
    const body = (
        <>
            <p className="text-sm font-arabic font-bold">
                {tr("أقل من {pct}٪ من مشابهات {scope}")
                    .replace("{pct}", String(pct))
                    .replace("{scope}", scope)}
            </p>
            <p className="text-xs font-arabic-body opacity-80">
                {tr("بناءً على {samples} إعلانًا مشابهًا")
                    .replace("{samples}", String(norm.samples))}
                {dateText ? ` · ${tr("حُسب في")} ${dateText}` : ""}
            </p>
            {norm.warning && (
                <p data-testid="price-percentile-warning"
                    className="text-xs font-arabic-body font-bold mt-1 flex items-center gap-1.5">
                    <Icon name="triangleAlert" className="w-4 h-4 shrink-0" />
                    {tr("سعر أقل بكثير من السوق — تحقق جيدًا قبل أي تحويل")}
                </p>
            )}
        </>
    );
    const cls = norm.warning
        ? "block rounded-2xl border border-[var(--warning)]/60 bg-[var(--warning)]/10 text-[var(--warning)] p-3"
        : "block rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] text-[var(--text)] p-3";
    return norm.warning ? (
        <Link to="/safety" data-testid="price-percentile-badge" className={cls}>
            {body}
        </Link>
    ) : (
        <div data-testid="price-percentile-badge" className={cls}>{body}</div>
    );
}

// ---- viewings ------------------------------------------------------

export function SafetyTipsList({ tips }) {
    const rows = normKeys((Array.isArray(tips) ? tips : [])
        .slice(0, 100)
        .map((tip) => labelOf(SAFETY_TIP_LABELS,
            isRecord(tip) ? safeText(tip.code, 64)
                : safeText(tip, 64))), 12);
    const shown = rows.length ? rows
        : normKeys(Object.values(SAFETY_TIP_LABELS), 12);
    return (
        <ul data-testid="safety-tips" className="space-y-1.5">
            {shown.map((key) => (
                <li key={key}
                    className="text-xs font-arabic-body text-[var(--text)] flex gap-1.5">
                    <Icon name="shield" className="w-3.5 h-3.5 shrink-0 text-[var(--primary-text)] mt-px" />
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
    const busyRef = useRef(false);
    const trapRef = useFocusTrap(typeof onClose === "function" ? onClose : undefined);

    const submit = async () => {
        if (busyRef.current) return;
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
        const listingId = safeId(listing?.id);
        const failMsg = tr("تعذر إرسال اقتراح المعاينة");
        if (!listingId) {
            setErr(failMsg);
            return;
        }
        busyRef.current = true;
        setBusy(true);
        try {
            await api.post("/viewings", {
                listing_id: listingId,
                proposed_at: at.toISOString(),
                place_name: safeText(place.trim(), 120),
                note: safeText(note.trim(), 500) || undefined,
                conversation_id: safeId(conversationId) || undefined,
                country_code:
                    safeText(countryCode, 8).trim() || undefined,
            });
            if (typeof onDone === "function") onDone();
            if (typeof onClose === "function") onClose();
        } catch (e) {
            setErr(errText(e, failMsg));
        } finally { busyRef.current = false; setBusy(false); }
    };

    return (
        <div className="fixed inset-0 z-50 bg-[var(--media-overlay)] flex items-end sm:items-center justify-center p-3"
            role="dialog" aria-modal="true" aria-label={tr("موعد معاينة آمن")} ref={trapRef} data-testid="viewing-dialog">
            <div className="shaary-sheet-enter bg-[var(--surface)] rounded-t-3xl sm:rounded-3xl border border-[var(--border)] w-full max-w-lg max-h-[90vh] overflow-y-auto p-4 sm:p-6 space-y-3">
                <div className="flex items-start justify-between gap-2">
                    <h2 className="font-arabic font-black text-lg text-[var(--text)] flex items-center gap-2">
                        <Icon name="calendarClock" className="w-5 h-5 text-[var(--primary-text)]" />
                        {tr("موعد معاينة آمن")}
                    </h2>
                    <button type="button"
                        onClick={typeof onClose === "function"
                            ? onClose : undefined}
                        aria-label={tr("إغلاق")}
                        className="p-1.5 rounded-full bg-[var(--surface-elevated)] text-[var(--text-muted)] min-w-12 min-h-12 grid place-items-center">
                        <Icon name="close" className="w-4 h-4" />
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
                        <Icon name="pin" className="w-3.5 h-3.5" />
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
                <SafeMeetingChecklist scope={safeId(listing?.id) || "general"} place={place} when={when} title={safeText(listing?.title, 200)} />
                <Link to="/safety"
                    className="text-xs font-arabic font-bold text-[var(--primary-text)] hover:underline inline-flex items-center min-h-12">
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
                    className="w-full py-3 rounded-2xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm disabled:opacity-50 min-h-12">
                    {busy ? tr("جاري الإرسال...") : tr("اقترح موعد معاينة")}
                </button>
            </div>
        </div>
    );
}

// ---- S09: interactive safe-meeting checklist ------------------------
// Synced to the account (GET/PUT /trust/safe-meeting-checklist) with
// a localStorage fallback for guests/offline; share sends the
// meeting details + checked steps to a person the user trusts.
export function SafeMeetingChecklist({ scope = "general", place = "", when = "", title = "" }) {
    const scopeKey = safeText(scope, 64).replace(/[^A-Za-z0-9_-]/g, "") || "general";
    const storageKey = `shaary:safe-meeting:${scopeKey}`;
    const [checked, setChecked] = useState(() => {
        try { return safeMeetingChecked(localStorage.getItem(storageKey)); }
        catch (_) { return []; }
    });
    const [shareNote, setShareNote] = useState("");
    useEffect(() => {
        try { setChecked(safeMeetingChecked(localStorage.getItem(storageKey))); }
        catch (_) { setChecked([]); }
        let active = true;
        api.get("/trust/safe-meeting-checklist").then(({ data }) => {
            if (!active || !data || typeof data !== "object") return;
            const items = data.items && typeof data.items === "object" ? data.items : {};
            const fromServer = SAFE_MEETING_CHECKLIST_CODES.filter((c) => items[c] === true);
            if (fromServer.length) setChecked(fromServer);
        }).catch(() => {});
        return () => { active = false; };
    }, [storageKey]);
    const persist = (next) => {
        setChecked(next);
        try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch (_) {}
        const items = {};
        for (const c of SAFE_MEETING_CHECKLIST_CODES) items[c] = next.includes(c);
        api.put("/trust/safe-meeting-checklist", { items }).catch(() => toast.error(tr("تعذر تنفيذ الإجراء")));
    };
    const share = async () => {
        const lines = [tr("تفاصيل لقاء آمن من شاري")];
        const cleanTitle = safeText(title, 200).trim();
        const cleanPlace = safeText(place, 200).trim();
        const cleanWhen = safeText(when, 100).trim();
        if (cleanTitle) lines.push(cleanTitle);
        if (cleanPlace) lines.push(`${tr("مكان عام للمقابلة")}: ${cleanPlace}`);
        if (cleanWhen) lines.push(`${tr("موعد المعاينة")}: ${cleanWhen}`);
        for (const code of SAFE_MEETING_CHECKLIST_CODES) {
            lines.push(`${checked.includes(code) ? "[x]" : "[ ]"} ${tr(SAFETY_TIP_LABELS[code])}`);
        }
        const text = lines.join("\n");
        try {
            if (typeof navigator !== "undefined" && navigator.share) {
                await navigator.share({ text });
                setShareNote("");
                return;
            }
            throw new Error("no-share");
        } catch (e) {
            if (e && e.name === "AbortError") return;
            try {
                await navigator.clipboard.writeText(text);
                setShareNote(tr("تم نسخ تفاصيل اللقاء — الصقها لشخص تثق به"));
            } catch (_) {
                setShareNote(tr("تعذرت المشاركة — انسخ التفاصيل يدويًا"));
            }
        }
    };
    return (
        <section data-testid="safe-meeting-checklist" className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-arabic font-bold text-sm text-[var(--text)] flex items-center gap-1.5">
                    <Icon name="shield" className="w-4 h-4 text-[var(--primary-text)]" />
                    {tr("قائمة اللقاء الآمن")}
                </h3>
                <span data-testid="safe-meeting-progress" className="text-xs font-arabic-body text-[var(--text-muted)]">
                    {tr("{done} من {total} خطوات مكتملة")
                        .replace("{done}", String(checked.length))
                        .replace("{total}", String(SAFE_MEETING_CHECKLIST_CODES.length))}
                </span>
            </div>
            <p className="text-xs font-arabic-body text-[var(--text-muted)]">
                {tr("علّم على كل خطوة قبل اللقاء؛ تُحفظ القائمة في حسابك وعلى جهازك.")}
            </p>
            <ul className="space-y-1">
                {SAFE_MEETING_CHECKLIST_CODES.map((code) => (
                    <li key={code}>
                        <label className="flex items-start gap-2 text-xs font-arabic-body text-[var(--text)] min-h-12 py-1 cursor-pointer">
                            <input type="checkbox" data-testid={`safe-meeting-${code}`}
                                checked={checked.includes(code)}
                                onChange={() => persist(safeMeetingToggle(checked, code))}
                                className="mt-0.5 w-5 h-5 shrink-0" />
                            <span>{tr(SAFETY_TIP_LABELS[code])}</span>
                        </label>
                    </li>
                ))}
            </ul>
            <div className="flex flex-wrap gap-2">
                <button type="button" data-testid="safe-meeting-share" onClick={share}
                    className="rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 text-xs font-arabic font-bold min-h-12">
                    {tr("مشاركة تفاصيل اللقاء")}
                </button>
                <button type="button" data-testid="safe-meeting-reset"
                    onClick={() => persist([])}
                    className="rounded-xl border border-[var(--border)] px-4 py-2 text-xs font-arabic font-bold text-[var(--text-muted)] min-h-12">
                    {tr("إعادة تعيين القائمة")}
                </button>
            </div>
            {shareNote && (
                <p data-testid="safe-meeting-share-note" role="status"
                    className="text-xs font-arabic-body font-bold text-[var(--text-muted)]">
                    {shareNote}
                </p>
            )}
        </section>
    );
}
