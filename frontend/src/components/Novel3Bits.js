import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { Link } from "react-router-dom";
import MyListingPicker from "@/components/MyListingPicker";

// Novel completion hub: swap chains, moving mode, trust circle,
// possession renewal, smart season, chat guardian (10s hold),
// no-fee jobs, agreement summary, waitlist, dialect learning,
// intent inbox, car timeline, deal stories, unit groups,
// quality missions, follower offers, why-we-warn, translation.
// No payments/escrow/shipping anywhere — meet in public.

const btn = "px-3 py-1.5 rounded-full text-xs font-arabic font-bold border border-[var(--border)] bg-[var(--surface-elevated)] text-[var(--text)] min-h-11 disabled:opacity-50";
const primaryBtn = "px-3 py-1.5 rounded-full text-xs font-arabic font-bold bg-[var(--primary)] text-[var(--primary-fg)] min-h-11 disabled:opacity-50";
const field = "px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] text-sm text-[var(--text)] w-full";
const card = "bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-4 space-y-3";
const titleCls = "font-arabic font-bold text-[var(--text)]";
const muted = "text-xs text-[var(--text-muted)]";

// Local (not UTC) today as YYYY-MM-DD: toISOString() is UTC, so in
// UTC+2/+3 markets an odometer entry added after local midnight was
// dated the previous day.
function localToday() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function fail(e) {
    toast.error(formatApiError(e.response?.data?.detail)
        || tr("تعذر تنفيذ الإجراء"));
}

export function Novel3Hub({ user, countryCode }) {
    const [listingId, setListingId] = useState("");
    const [out, setOut] = useState(null);
    const [season, setSeason] = useState(null);
    const [missions, setMissions] = useState([]);
    const [renewals, setRenewals] = useState([]);
    const [guardText, setGuardText] = useState("");
    const [guard, setGuard] = useState(null);
    const [hold, setHold] = useState(0);
    const [waitCat, setWaitCat] = useState("");
    const [waitPrice, setWaitPrice] = useState("");
    const [otherId, setOtherId] = useState("");
    const [deadline, setDeadline] = useState("");
    const [discount, setDiscount] = useState("");
    const [hours, setHours] = useState("24");
    const [km, setKm] = useState("");
    const [dealId, setDealId] = useState("");
    const [evidence, setEvidence] = useState("");
    const [waitId, setWaitId] = useState("");

    const load = useCallback(() => {
        if (!user) return;
        api.get("/market/season").then(({ data }) => setSeason(data))
            .catch(() => {});
        api.get("/missions").then(({ data }) => setMissions(data.items || []))
            .catch(() => {});
        api.get("/users/me/possession-renewals")
            .then(({ data }) => setRenewals(data.items || []))
            .catch(() => setRenewals([]));
    }, [user]);
    useEffect(() => { load(); }, [load]);

    useEffect(() => {
        if (!hold) return undefined;
        const t = setInterval(
            () => setHold((h) => Math.max(0, h - 1)), 1000);
        return () => clearInterval(t);
    }, [hold > 0]); // eslint-disable-line react-hooks/exhaustive-deps

    const show = (label, promise) => promise
        .then(({ data }) => setOut({ label, data }))
        .catch(fail);

    const checkGuardian = async () => {
        try {
            const { data } = await api.post("/chat/guardian/check",
                { text: guardText });
            setGuard(data);
            if (data.risk) setHold(data.hold_seconds || 10);
        } catch (e) { fail(e); }
    };
    const guardianAction = async (action) => {
        try {
            await api.post("/chat/guardian/check",
                { text: guardText, action });
            toast.success(tr("تم تسجيل اختيارك"));
            setGuard(null);
        } catch (e) { fail(e); }
    };

    if (!user) {
        return <p className={muted}>{tr("سجّل دخولك لاستخدام هذه الأدوات")}</p>;
    }
    const lid = listingId.trim();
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
                        {season.categories?.length ? ` · ${season.categories.join(" · ")}` : ""}
                    </p>
                )}
                {season?.templates?.length ? (
                    <p className={muted} data-testid="season-templates">
                        {tr("قوالب الموسم")}: {season.templates.join(" · ")}
                    </p>
                ) : null}
                {renewals.length ? (
                    <ul className="space-y-1" data-testid="possession-renewals">
                        {renewals.map((r) => (
                            <li key={r.listing_id} className="flex flex-wrap items-center gap-2 text-sm text-[var(--text)]">
                                <span>{r.title || r.listing_id}</span>
                                <Link to={`/listing/${r.listing_id}`} className={btn}>
                                    {tr("إعادة تحدي الحيازة")}
                                </Link>
                            </li>
                        ))}
                    </ul>
                ) : null}
                <MyListingPicker value={listingId} onChange={setListingId} countryCode={countryCode} />
                <input aria-label={tr("حقل")} className={field} value={listingId}
                    onChange={(e) => setListingId(e.target.value)}
                    placeholder={tr("معرّف الإعلان")} />
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={btn} disabled={!lid}
                        onClick={() => show("chains", api.get(
                            "/barter/swap-chains",
                            { params: { listing_id: lid } }))}>
                        {tr("سلاسل مقايضة ثلاثية")}
                    </button>
                    <button type="button" className={btn} disabled={!lid}
                        onClick={() => show("moving", api.get(
                            `/listings/${lid}/moving-mode`))}>
                        {tr("وضع المغادرة والنقل")}
                    </button>
                    <button type="button" className={btn} disabled={!lid}
                        onClick={() => show("trust", api.get(
                            `/listings/${lid}/trust-circle`))}>
                        {tr("دائرة الثقة")}
                    </button>
                    <button type="button" className={btn} disabled={!lid}
                        onClick={() => show("warn", api.get(
                            `/listings/${lid}/why-we-warn`))}>
                        {tr("لماذا نحذّرك؟")}
                    </button>
                    <button type="button" className={btn} disabled={!lid}
                        onClick={() => show("nofee", api.get(
                            `/listings/${lid}/no-fee-job`))}>
                        {tr("وظيفة بلا رسوم أبدًا")}
                    </button>
                    <button type="button" className={btn} disabled={!lid}
                        onClick={() => show("car", api.get(
                            `/listings/${lid}/car-timeline`))}>
                        {tr("خط زمني العداد")}
                    </button>
                    <button type="button" className={btn} disabled={!lid}
                        onClick={() => show("translate", api.post(
                            `/listings/${lid}/translate`,
                            { target_lang: "en" }))}>
                        {tr("ترجمة الإعلان")}
                    </button>
                    <button type="button" className={btn}
                        onClick={() => show("renewals", api.get(
                            "/users/me/possession-renewals"))}>
                        {tr("تجديد الحيازة الدوري")}
                    </button>
                    <button type="button" className={btn}
                        onClick={() => show("inbox", api.get(
                            "/inbox/intents"))}>
                        {tr("صندوق وارد مصنّف بالنية")}
                    </button>
                    <button type="button" className={btn}
                        onClick={() => show("stories", api.get(
                            "/deal-stories"))}>
                        {tr("قصص صفقات موثقة")}
                    </button>
                    <button type="button" className={btn}
                        onClick={() => show("units", api.get(
                            "/real-estate/unit-groups"))}>
                        {tr("وحدة واحدة بطاقة واحدة")}
                    </button>
                </div>
                {out && (
                    <pre className="text-xs whitespace-pre-wrap break-words text-[var(--text)]"
                        data-testid="novel3-output">
                        {JSON.stringify(out.data, null, 1)}
                    </pre>
                )}
            </section>

            <section className={card}>
                <h3 className={titleCls}>{tr("حارس المحادثة")}</h3>
                <textarea aria-label={tr("نص")} className={field} value={guardText}
                    onChange={(e) => setGuardText(e.target.value)}
                    placeholder={tr("الصق رسالة للتحقق منها قبل الإرسال")} />
                <button type="button" className={primaryBtn}
                    disabled={!guardText.trim()}
                    onClick={checkGuardian}>
                    {tr("تحقق قبل الإرسال")}
                </button>
                {guard?.risk && (
                    <div className="space-y-2">
                        {guard.patterns.map((p) => (
                            <p key={p.code} className="text-sm text-red-600">
                                {tr(p.warning_ar)}
                            </p>
                        ))}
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
            </section>

            <section className={card}>
                <h3 className={titleCls}>{tr("قائمة انتظار السلعة النادرة")}</h3>
                <div className="flex gap-2">
                    <input aria-label={tr("حقل")} className={field} value={waitCat}
                        onChange={(e) => setWaitCat(e.target.value)}
                        placeholder={tr("الفئة")} />
                    <input aria-label={tr("حقل")} className={field} value={waitPrice}
                        inputMode="numeric"
                        onChange={(e) => setWaitPrice(e.target.value)}
                        placeholder={tr("سقف السعر")} />
                </div>
                <button type="button" className={primaryBtn}
                    disabled={!waitCat || !waitPrice}
                    onClick={() => show("waitlist", api.post(
                        "/waitlist",
                        { category: waitCat,
                          max_price: Number(waitPrice) }))}>
                    {tr("سجّل انتظاري")}
                </button>
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={btn}
                        onClick={() => show("waitlist-mine", api.get("/waitlist"))}>
                        {tr("قائمة الانتظار")}
                    </button>
                    <button type="button" className={btn} disabled={!waitCat}
                        onClick={() => show("waitlist-demand", api.get(
                            "/waitlist/demand",
                            { params: { category: waitCat } }))}>
                        {tr("الطلب قبل النشر")}
                    </button>
                    <input aria-label={tr("معرّف قائمة الانتظار")} className={field}
                        value={waitId} onChange={(e) => setWaitId(e.target.value)}
                        placeholder={tr("معرّف قائمة الانتظار")} />
                    <button type="button" className={btn} disabled={!waitId.trim()}
                        onClick={() => show("waitlist-leave", api.delete(
                            `/waitlist/${waitId.trim()}`))}>
                        {tr("مغادرة قائمة الانتظار")}
                    </button>
                </div>
            </section>

            <section className={card}>
                <h3 className={titleCls}>{tr("ملخص اتفاق قبل اللقاء")}</h3>
                <input aria-label={tr("معرّف المستخدم")} className={field}
                    value={otherId} onChange={(e) => setOtherId(e.target.value)}
                    placeholder={tr("معرّف المستخدم")} />
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={btn} disabled={!otherId.trim()}
                        onClick={() => show("agreement", api.get(
                            "/chat/agreement-summary",
                            { params: { other_user_id: otherId.trim(),
                                        listing_id: lid || undefined } }))}>
                        {tr("ملخص اتفاق قبل اللقاء")}
                    </button>
                    <button type="button" className={primaryBtn} disabled={!otherId.trim()}
                        onClick={() => show("agreement-confirm", api.post(
                            "/chat/agreement-summary/confirm",
                            { other_user_id: otherId.trim(),
                              listing_id: lid || null }))}>
                        {tr("تأكيد")}
                    </button>
                    <button type="button" className={btn} disabled={!otherId.trim()}
                        onClick={() => show("vouch", api.post(
                            "/trust-circle/vouch",
                            { user_id: otherId.trim() }))}>
                        {tr("أوصي بهذا المستخدم")}
                    </button>
                    <button type="button" className={btn} disabled={!otherId.trim()}
                        onClick={() => show("unvouch", api.delete(
                            `/trust-circle/vouch/${otherId.trim()}`))}>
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
                        onChange={(e) => setDiscount(e.target.value)}
                        placeholder={tr("أقصى خصم")} />
                    <input aria-label={tr("عدد الساعات")} className={field}
                        inputMode="numeric" value={hours}
                        onChange={(e) => setHours(e.target.value)}
                        placeholder={tr("عدد الساعات")} />
                </div>
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={btn}
                        disabled={!lid || !deadline || !discount}
                        onClick={() => show("moving-set", api.put(
                            `/listings/${lid}/moving-mode`,
                            { deadline, max_discount_pct: Number(discount) }))}>
                        {tr("تفعيل وضع المغادرة")}
                    </button>
                    <button type="button" className={btn} disabled={!lid}
                        onClick={() => show("moving-off", api.delete(
                            `/listings/${lid}/moving-mode`))}>
                        {tr("إيقاف وضع المغادرة")}
                    </button>
                    <button type="button" className={btn}
                        disabled={!lid || !discount}
                        onClick={() => show("follower-offer", api.post(
                            `/listings/${lid}/follower-offer`,
                            { discount_pct: Number(discount),
                              hours: Number(hours) || 24 }))}>
                        {tr("عرض خاص للمتابعين")}
                    </button>
                </div>
                <div className="flex gap-2">
                    <input aria-label={tr("قراءة العداد")} className={field}
                        inputMode="numeric" value={km}
                        onChange={(e) => setKm(e.target.value)}
                        placeholder={tr("قراءة العداد")} />
                    <button type="button" className={btn}
                        disabled={!lid || !km.trim() || !Number.isFinite(Number(km)) || Number(km) < 0 || Number(km) > 2000000}
                        onClick={() => show("car-add", api.put(
                            `/listings/${lid}/car-timeline`,
                            { entries: [{ date: localToday(),
                                          odometer_km: Number(km) }] }))}>
                        {tr("إضافة قراءة عداد")}
                    </button>
                </div>
                <div className="flex gap-2">
                    <input aria-label={tr("معرّف الصفقة")} className={field}
                        value={dealId} onChange={(e) => setDealId(e.target.value)}
                        placeholder={tr("معرّف الصفقة")} />
                    <button type="button" className={btn} disabled={!dealId.trim()}
                        onClick={() => show("deal-story", api.post(
                            `/deal-confirmations/${dealId.trim()}/story`,
                            { note: "", consent_public: true }))}>
                        {tr("نشر قصة الصفقة")}
                    </button>
                </div>
            </section>

            <section className={card}>
                <h3 className={titleCls}>{tr("مهام جودة بالكوينز")}</h3>
                <input aria-label={tr("معرّف الدليل")} className={field}
                    value={evidence} onChange={(e) => setEvidence(e.target.value)}
                    placeholder={tr("معرّف الدليل")} />
                {missions.map((m) => (
                    <p key={m.key} className="text-sm text-[var(--text)]">
                        {tr(m.label_ar)} · {m.coins} ·{" "}
                        {m.done_this_week}/{m.weekly_cap}{" "}
                        <button type="button" className={btn}
                            disabled={!evidence.trim() || !m.available}
                            onClick={() => show("mission-claim", api.post(
                                `/missions/${m.key}/claim`,
                                { evidence_ref: evidence.trim() }))}>
                            {tr("مطالبة بالكوينز")}
                        </button>
                    </p>
                ))}
            </section>
        </div>
    );
}
