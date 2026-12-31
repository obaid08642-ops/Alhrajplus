import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { Link } from "react-router-dom";
import MyListingPicker from "@/components/MyListingPicker";
import ReportDialog from "@/components/ReportDialog";

// Novel completion hub: swap chains, moving mode, trust circle,
// possession renewal, smart season, chat guardian (10s hold),
// no-fee jobs, agreement summary, waitlist, dialect learning,
// intent inbox, car timeline, deal stories, unit groups,
// follower offers, why-we-warn, translation.
// No payments/escrow/shipping anywhere — meet in public.

const btn = "px-3 py-1.5 rounded-full text-xs font-arabic font-bold border border-[var(--border)] bg-[var(--surface-elevated)] text-[var(--text)] min-h-[48px] disabled:opacity-50";
const primaryBtn = "px-3 py-1.5 rounded-full text-xs font-arabic font-bold bg-[var(--primary)] text-[var(--primary-fg)] min-h-[48px] disabled:opacity-50";
const field = "min-h-[48px] px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] text-sm text-[var(--text)] w-full";
const card = "bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 space-y-3";
const titleCls = "font-arabic font-bold text-[var(--text)]";
const muted = "text-xs text-[var(--text-muted)]";


// Malformed-payload guards: API rows/props may be null, objects,
// duplicated, or oversized; nothing below may crash render or leak
// into a request.
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeText = (v, max) => (typeof v === "string" ? v.trim().slice(0, max)
    : typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : "");
const safeId = (v) => safeText(v, 128);
const clip = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const safeNum = (v, min, max) => (typeof v === "number" && Number.isFinite(v)
    && v >= min && v <= max ? v : null);
function normStringList(raw, cap) {
    const seen = new Set(); const out = [];
    for (const v of Array.isArray(raw) ? raw : []) {
        const t = safeText(v, 100);
        if (!t || seen.has(t)) continue;
        seen.add(t); out.push(t);
        if (out.length >= cap) break;
    }
    return out;
}
function normSeason(raw) {
    if (!isRecord(raw)) return null;
    return { label_ar: safeText(raw.label_ar, 200),
        categories: normStringList(raw.categories, 20),
        templates: normStringList(raw.templates, 20) };
}
function rowsOf(data) {
    return Array.isArray(data) ? data
        : isRecord(data) && Array.isArray(data.items) ? data.items : [];
}
function normRenewals(data) {
    const seen = new Set(); const out = [];
    for (const r of rowsOf(data)) {
        if (!isRecord(r)) continue;
        const id = safeId(r.listing_id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({ listing_id: id, title: safeText(r.title, 200) });
        if (out.length >= 50) break;
    }
    return out;
}
function normGuard(raw) {
    if (!isRecord(raw)) return null;
    const risk = raw.risk === true;
    const seen = new Set(); const patterns = [];
    for (const p of Array.isArray(raw.patterns) ? raw.patterns : []) {
        if (!isRecord(p)) continue;
        const code = safeText(p.code, 64);
        const warning = safeText(p.warning_ar, 500);
        if (!warning || seen.has(code || warning)) continue;
        seen.add(code || warning);
        patterns.push({ code: code || warning, warning_ar: warning });
        if (patterns.length >= 20) break;
    }
    const hold = safeNum(raw.hold_seconds, 0, 60);
    return { risk, patterns,
        hold_seconds: risk ? Math.floor(hold ?? 10) : 0 };
}
function errText(e, fallback) {
    try {
        return safeText(formatApiError(e?.response?.data?.detail), 500)
            || fallback;
    } catch (_) { return fallback; }
}
function safeJson(data) {
    try { return clip(JSON.stringify(data, null, 1) || "", 20000); }
    catch (_) { return ""; }
}
const numInput = (v) => (typeof v === "string" && v.trim() !== ""
    && Number.isFinite(Number(v)) ? Number(v) : null);
const validPrice = (v) => { const n = numInput(v);
    return n !== null && n > 0 && n <= 1e12; };
const validPct = (v, allowZero) => { const n = numInput(v);
    return n !== null && n <= 100 && (allowZero ? n >= 0 : n > 0); };
const validHours = (v) => { const n = numInput(v);
    return n !== null && Number.isInteger(n) && n >= 1 && n <= 720; };
const validDeadline = (v) => typeof v === "string"
    && /^\d{4}-\d{2}-\d{2}$/.test(v) && v >= localToday()
    && !Number.isNaN(Date.parse(v));

// Local (not UTC) today as YYYY-MM-DD: toISOString() is UTC, so in
// UTC+2/+3 markets an odometer entry added after local midnight was
// dated the previous day.
function localToday() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function fail(e) {
    toast.error(errText(e, tr("تعذر تنفيذ الإجراء")));
}

export function Novel3Hub({ user, countryCode }) {
    const [listingId, setListingId] = useState("");
    const [out, setOut] = useState(null);
    const [season, setSeason] = useState(null);
    const [renewals, setRenewals] = useState([]);
    const [guardText, setGuardText] = useState("");
    const [guard, setGuard] = useState(null);
    const [guardReportOpen, setGuardReportOpen] = useState(false);
    const [hold, setHold] = useState(0);
    const [waitCat, setWaitCat] = useState("");
    const [waitCats, setWaitCats] = useState([]);
    useEffect(() => {
        let cancelled = false;
        api.get("/meta/categories", { params: { view: "summary" } })
            .then(({ data }) => {
                if (cancelled) return;
                const items = Array.isArray(data?.items) ? data.items
                    : Array.isArray(data) ? data : [];
                const seen = new Set(); const out = [];
                for (const c of items.slice(0, 60)) {
                    if (!isRecord(c)) continue;
                    const key = safeText(c.key, 64);
                    const label = safeText(c.name_ar, 100) || safeText(c.name, 100) || key;
                    if (!key || key === "all" || seen.has(key)) continue;
                    seen.add(key); out.push({ key, label });
                }
                setWaitCats(out);
            })
            .catch(() => { if (!cancelled) setWaitCats([]); });
        return () => { cancelled = true; };
    }, []);
    const [waitPrice, setWaitPrice] = useState("");
    const [otherId, setOtherId] = useState("");
    const [deadline, setDeadline] = useState("");
    const [discount, setDiscount] = useState("");
    const [hours, setHours] = useState("24");
    const [km, setKm] = useState("");
    const [dealId, setDealId] = useState("");
    const [waitId, setWaitId] = useState("");

    const loadSeq = useRef(0);
    const busyRef = useRef(false);
    const guardRef = useRef(false);
    const load = useCallback(() => {
        const seq = ++loadSeq.current;
        setSeason(null); setRenewals([]);
        if (!isRecord(user)) return;
        const fresh = () => loadSeq.current === seq;
        api.get("/market/season")
            .then(({ data }) => { if (fresh()) setSeason(normSeason(data)); })
            .catch(() => {});
        api.get("/users/me/possession-renewals")
            .then(({ data }) => { if (fresh()) setRenewals(normRenewals(data)); })
            .catch(() => { if (fresh()) setRenewals([]); });
    }, [user]);
    useEffect(() => { load(); return () => { loadSeq.current += 1; }; }, [load]);

    useEffect(() => {
        if (!hold) return undefined;
        const t = setInterval(
            () => setHold((h) => Math.max(0, h - 1)), 1000);
        return () => clearInterval(t);
    }, [hold > 0]); // eslint-disable-line react-hooks/exhaustive-deps

    const show = (label, make) => {
        if (busyRef.current) return;
        busyRef.current = true;
        let promise;
        try { promise = make(); } catch (e) {
            busyRef.current = false; fail(e); return;
        }
        Promise.resolve(promise)
            .then(({ data }) => setOut({ label, data }))
            .catch(fail)
            .finally(() => { busyRef.current = false; });
    };

    const checkGuardian = async () => {
        if (guardRef.current) return;
        guardRef.current = true;
        try {
            const { data } = await api.post("/chat/guardian/check",
                { text: guardText });
            const next = normGuard(data);
            setGuard(next);
            if (next?.risk) setHold(next.hold_seconds);
        } catch (e) { fail(e); } finally { guardRef.current = false; }
    };
    const guardianAction = async (action) => {
        // Report is a REAL user report (canonical reason + details),
        // never a guardian re-check; the pasted text is not cleared.
        if (action === "report") { setGuardReportOpen(true); return; }
        if (guardRef.current) return;
        if (action !== "i_understand_continue" || hold > 0) return;
        guardRef.current = true;
        try {
            await api.post("/chat/guardian/check",
                { text: guardText, action });
            toast.success(tr("تم تسجيل اختيارك"));
            setGuard(null);
        } catch (e) { fail(e); } finally { guardRef.current = false; }
    };

    if (!isRecord(user)) {
        return <p className={muted}>{tr("سجّل دخولك لاستخدام هذه الأدوات")}</p>;
    }
    const lid = safeId(listingId);
    const cc = /^[A-Z]{2}$/.test(safeText(countryCode, 2))
        ? safeText(countryCode, 2) : undefined;
    return (
        <div className="space-y-4" data-testid="novel3-hub">
            <section className={card}>
                <h3 className={titleCls}>{tr("أدوات الجدية والثقة")}</h3>
                <p className={muted}>
                    {tr("لا مدفوعات ولا حجز أموال عندنا — قابل في مكان عام وافحص وادفع بنفسك")}
                </p>
                {season?.label_ar && (
                    <p className="text-sm text-[var(--text)]">
                        {tr("موسم ذكي")}: {tr(season.label_ar)}
                        {season.categories.length ? ` · ${season.categories.join(" · ")}` : ""}
                    </p>
                )}
                {season?.templates.length ? (
                    <p className={muted} data-testid="season-templates">
                        {tr("قوالب الموسم")}: {season.templates.join(" · ")}
                    </p>
                ) : null}
                {renewals.length ? (
                    <ul className="space-y-1" data-testid="possession-renewals">
                        {renewals.map((r) => (
                            <li key={r.listing_id} className="flex flex-wrap items-center gap-2 text-sm text-[var(--text)]">
                                <span>{r.title || r.listing_id}</span>
                                <Link to={`/listing/${encodeURIComponent(r.listing_id)}`} className={`${btn} inline-flex items-center`}>
                                    {tr("إعادة تحدي الحيازة")}
                                </Link>
                            </li>
                        ))}
                    </ul>
                ) : null}
                <MyListingPicker value={listingId} onChange={(v) => setListingId(safeId(v))} countryCode={cc} />
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={btn} disabled={!lid}
                        onClick={() => show("chains", () => api.get(
                            "/barter/swap-chains",
                            { params: { listing_id: lid } }))}>
                        {tr("سلاسل مقايضة ثلاثية")}
                    </button>
                    <button type="button" className={btn} disabled={!lid}
                        onClick={() => show("moving", () => api.get(
                            `/listings/${encodeURIComponent(lid)}/moving-mode`))}>
                        {tr("وضع المغادرة والنقل")}
                    </button>
                    <button type="button" className={btn} disabled={!lid}
                        onClick={() => show("trust", () => api.get(
                            `/listings/${encodeURIComponent(lid)}/trust-circle`))}>
                        {tr("دائرة الثقة")}
                    </button>
                    <button type="button" className={btn} disabled={!lid}
                        onClick={() => show("warn", () => api.get(
                            `/listings/${encodeURIComponent(lid)}/why-we-warn`))}>
                        {tr("لماذا نحذّرك؟")}
                    </button>
                    <button type="button" className={btn} disabled={!lid}
                        onClick={() => show("nofee", () => api.get(
                            `/listings/${encodeURIComponent(lid)}/no-fee-job`))}>
                        {tr("وظيفة بلا رسوم أبدًا")}
                    </button>
                    <button type="button" className={btn} disabled={!lid}
                        onClick={() => show("car", () => api.get(
                            `/listings/${encodeURIComponent(lid)}/car-timeline`))}>
                        {tr("خط زمني العداد")}
                    </button>
                    <button type="button" className={btn} disabled={!lid}
                        onClick={() => show("translate", () => api.post(
                            `/listings/${encodeURIComponent(lid)}/translate`,
                            { target_lang: "en" }))}>
                        {tr("ترجمة الإعلان")}
                    </button>
                    <button type="button" className={btn}
                        onClick={() => show("renewals", () => api.get(
                            "/users/me/possession-renewals"))}>
                        {tr("تجديد الحيازة الدوري")}
                    </button>
                    <button type="button" className={btn}
                        onClick={() => show("inbox", () => api.get(
                            "/inbox/intents"))}>
                        {tr("صندوق وارد مصنّف بالنية")}
                    </button>
                    <button type="button" className={btn}
                        onClick={() => show("stories", () => api.get(
                            "/deal-stories"))}>
                        {tr("قصص صفقات موثقة")}
                    </button>
                    <button type="button" className={btn}
                        onClick={() => show("units", () => api.get(
                            "/real-estate/unit-groups"))}>
                        {tr("وحدة واحدة بطاقة واحدة")}
                    </button>
                </div>
                {out && (
                    <pre className="text-xs whitespace-pre-wrap break-words text-[var(--text)]"
                        data-testid="novel3-output">
                        {safeJson(out.data)}
                    </pre>
                )}
            </section>

            <section className={card}>
                <h3 className={titleCls}>{tr("حارس المحادثة")}</h3>
                <textarea aria-label={tr("نص")} className={field} value={guardText}
                    onChange={(e) => setGuardText(clip(e.target.value, 2000))}
                    placeholder={tr("الصق رسالة للتحقق منها قبل الإرسال")} />
                <button type="button" className={primaryBtn}
                    disabled={!guardText.trim()}
                    onClick={checkGuardian}>
                    {tr("تحقق قبل الإرسال")}
                </button>
                {guard?.risk && (
                    <div className="space-y-2">
                        {guard.patterns.map((p) => (
                            <p key={p.code} className="text-sm text-[var(--danger)]">
                                {tr(p.warning_ar)}
                            </p>
                        ))}
                        <input aria-label={tr("معرّف المستخدم")} className={field}
                            value={otherId}
                            onChange={(e) => setOtherId(clip(e.target.value, 128))}
                            placeholder={tr("معرّف المستخدم")} />
                        <div className="flex gap-2">
                            <button type="button" className={btn}
                                onClick={() => guardianAction("report")}>
                                {tr("إبلاغ")}
                            </button>
                            <button type="button" className={btn}
                                disabled={hold > 0}
                                onClick={() => guardianAction(
                                    "i_understand_continue")}>
                                {tr("أفهم، أكمل")}
                                {hold > 0 ? ` (${hold})` : ""}
                            </button>
                        </div>
                    </div>
                )}
                {guard && !guard.risk && (
                    <p className={muted}>{tr("لا نمط احتيال معروف في هذه الرسالة")}</p>
                )}
                <ReportDialog open={guardReportOpen}
                    title={tr("الإبلاغ عن المستخدم")} initialReason="scam"
                    onClose={() => setGuardReportOpen(false)}
                    onSubmit={async (reason, details) => {
                        const targetId = safeId(otherId);
                        if (!targetId) {
                            toast.error(tr("معرّف المستخدم"));
                            throw new Error("target_user_required");
                        }
                        const codes = (guard?.patterns || [])
                            .map((pat) => pat.code).filter(Boolean).join(",");
                        try {
                            await api.post("/reports", {
                                target_type: "user", target_id: targetId, reason,
                                details: [details, codes ? `guardian:${codes}` : ""]
                                    .filter(Boolean).join(" ").slice(0, 1000),
                            });
                            toast.success(tr("تم استلام بلاغك"));
                            setGuard(null);
                        } catch (e) {
                            toast.error(tr("تعذر إرسال البلاغ"));
                            throw e;
                        }
                    }} />
            </section>

            <section className={card}>
                <h3 className={titleCls}>{tr("قائمة انتظار السلعة النادرة")}</h3>
                <div className="flex gap-2">
                    <select aria-label={tr("الفئة")} className={field} value={waitCat}
                        onChange={(e) => setWaitCat(
                            waitCats.some((c) => c.key === e.target.value)
                                ? e.target.value : "")}>
                        <option value="">{tr("اختر الفئة")}</option>
                        {waitCats.map((c) => (
                            <option key={c.key} value={c.key}>{c.label}</option>
                        ))}
                    </select>
                    <input aria-label={tr("سقف السعر")} className={field} value={waitPrice}
                        inputMode="numeric"
                        onChange={(e) => setWaitPrice(clip(e.target.value, 20))}
                        placeholder={tr("سقف السعر")} />
                </div>
                <button type="button" className={primaryBtn}
                    disabled={!waitCat.trim() || !validPrice(waitPrice)}
                    onClick={() => show("waitlist", () => api.post(
                        "/waitlist",
                        { category: waitCat.trim(),
                          max_price: Number(waitPrice) }))}>
                    {tr("سجّل انتظاري")}
                </button>
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={btn}
                        onClick={() => show("waitlist-mine", () => api.get("/waitlist"))}>
                        {tr("قائمة الانتظار")}
                    </button>
                    <button type="button" className={btn} disabled={!waitCat.trim()}
                        onClick={() => show("waitlist-demand", () => api.get(
                            "/waitlist/demand",
                            { params: { category: waitCat.trim() } }))}>
                        {tr("الطلب قبل النشر")}
                    </button>
                    <input aria-label={tr("معرّف قائمة الانتظار")} className={field}
                        value={waitId} onChange={(e) => setWaitId(clip(e.target.value, 128))}
                        placeholder={tr("معرّف قائمة الانتظار")} />
                    <button type="button" className={btn} disabled={!waitId.trim()}
                        onClick={() => show("waitlist-leave", () => api.delete(
                            `/waitlist/${encodeURIComponent(safeId(waitId))}`))}>
                        {tr("مغادرة قائمة الانتظار")}
                    </button>
                </div>
            </section>

            <section className={card}>
                <h3 className={titleCls}>{tr("ملخص اتفاق قبل اللقاء")}</h3>
                <input aria-label={tr("معرّف المستخدم")} className={field}
                    value={otherId} onChange={(e) => setOtherId(clip(e.target.value, 128))}
                    placeholder={tr("معرّف المستخدم")} />
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={btn} disabled={!otherId.trim()}
                        onClick={() => show("agreement", () => api.get(
                            "/chat/agreement-summary",
                            { params: { other_user_id: otherId.trim(),
                                        listing_id: lid || undefined } }))}>
                        {tr("ملخص اتفاق قبل اللقاء")}
                    </button>
                    <button type="button" className={primaryBtn} disabled={!otherId.trim()}
                        onClick={() => show("agreement-confirm", () => api.post(
                            "/chat/agreement-summary/confirm",
                            { other_user_id: otherId.trim(),
                              listing_id: lid || null }))}>
                        {tr("تأكيد")}
                    </button>
                    <button type="button" className={btn} disabled={!otherId.trim()}
                        onClick={() => show("vouch", () => api.post(
                            "/trust-circle/vouch",
                            { user_id: otherId.trim() }))}>
                        {tr("أوصي بهذا المستخدم")}
                    </button>
                    <button type="button" className={btn} disabled={!otherId.trim()}
                        onClick={() => show("unvouch", () => api.delete(
                            `/trust-circle/vouch/${encodeURIComponent(safeId(otherId))}`))}>
                        {tr("إلغاء التوصية")}
                    </button>
                </div>
            </section>

            <section className={card}>
                <h3 className={titleCls}>{tr("إجراءات على إعلاني")}</h3>
                <div className="flex gap-2">
                    <input aria-label={tr("الموعد النهائي")} className={field}
                        type="date" value={deadline}
                        onChange={(e) => setDeadline(e.target.value)} />
                    <input aria-label={tr("أقصى خصم")} className={field}
                        inputMode="numeric" value={discount}
                        onChange={(e) => setDiscount(clip(e.target.value, 20))}
                        placeholder={tr("أقصى خصم")} />
                    <input aria-label={tr("عدد الساعات")} className={field}
                        inputMode="numeric" value={hours}
                        onChange={(e) => setHours(clip(e.target.value, 10))}
                        placeholder={tr("عدد الساعات")} />
                </div>
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={btn}
                        disabled={!lid || !validDeadline(deadline) || !validPct(discount, true)}
                        onClick={() => show("moving-set", () => api.put(
                            `/listings/${encodeURIComponent(lid)}/moving-mode`,
                            { deadline, max_discount_pct: Number(discount) }))}>
                        {tr("تفعيل وضع المغادرة")}
                    </button>
                    <button type="button" className={btn} disabled={!lid}
                        onClick={() => show("moving-off", () => api.delete(
                            `/listings/${encodeURIComponent(lid)}/moving-mode`))}>
                        {tr("إيقاف وضع المغادرة")}
                    </button>
                    <button type="button" className={btn}
                        disabled={!lid || !validPct(discount, false) || !validHours(hours)}
                        onClick={() => show("follower-offer", () => api.post(
                            `/listings/${encodeURIComponent(lid)}/follower-offer`,
                            { discount_pct: Number(discount),
                              hours: Number(hours) }))}>
                        {tr("عرض خاص للمتابعين")}
                    </button>
                </div>
                <div className="flex gap-2">
                    <input aria-label={tr("قراءة العداد")} className={field}
                        inputMode="numeric" value={km}
                        onChange={(e) => setKm(clip(e.target.value, 20))}
                        placeholder={tr("قراءة العداد")} />
                    <button type="button" className={btn}
                        disabled={!lid || !km.trim() || !Number.isFinite(Number(km)) || Number(km) < 0 || Number(km) > 2000000}
                        onClick={() => show("car-add", () => api.put(
                            `/listings/${encodeURIComponent(lid)}/car-timeline`,
                            { entries: [{ date: localToday(),
                                          odometer_km: Number(km) }] }))}>
                        {tr("إضافة قراءة عداد")}
                    </button>
                </div>
                <div className="flex gap-2">
                    <input aria-label={tr("معرّف الصفقة")} className={field}
                        value={dealId} onChange={(e) => setDealId(clip(e.target.value, 128))}
                        placeholder={tr("معرّف الصفقة")} />
                    <button type="button" className={btn} disabled={!dealId.trim()}
                        onClick={() => show("deal-story", () => api.post(
                            `/deal-confirmations/${encodeURIComponent(safeId(dealId))}/story`,
                            { note: "", consent_public: true }))}>
                        {tr("نشر قصة الصفقة")}
                    </button>
                </div>
            </section>
        </div>
    );
}
