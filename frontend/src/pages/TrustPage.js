import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ShieldCheck, Star } from "lucide-react";
import { toast } from "sonner";
import api, { formatApiError } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useCountry } from "@/contexts/CountryContext";
import { tr } from "@/contexts/I18nContext";
import {
    BLIND_RATING_STATUS_LABELS, LICENCE_TYPE_LABELS,
    SELLER_OFFER_STATUS_LABELS, SERIOUSNESS_EVENT_LABELS,
    SERIOUSNESS_LEVEL_LABELS, TRANSPARENCY_METRIC_LABELS,
    VERIFICATION_LEVEL_LABELS, VERIFICATION_STATUS_LABELS,
    VERIFICATION_TIER_LABELS, labelOf,
} from "@/lib/trustSweep";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

// Final sweep Phase B hub: blind ratings after delivery PIN,
// seriousness record + appeal, tiered verification levels,
// seller offers to interested users, and per-country trust
// transparency. No payments: agreements only, money stays offline.

const TABS = [
    ["ratings", "التقييم الأعمى"], // i18n-data: tr() key
    ["seriousness", "سجل الجدية"], // i18n-data: tr() key
    ["verification", "مستويات التوثيق"], // i18n-data: tr() key
    ["seller-offers", "عروض البائعين"], // i18n-data: tr() key
    ["transparency", "شفافية الثقة"], // i18n-data: tr() key
];

const btn = "rounded-xl border border-[var(--border)] px-3 py-2 text-sm font-black text-[var(--text)] min-h-11 disabled:opacity-60";
const btnPrimary = "rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-3 py-2 text-sm font-black min-h-11 disabled:opacity-60";
const inputCls = "w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)]";

function Card({ title, status, children, actions }) {
    return (
        <article className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic">
            <div className="flex flex-wrap items-center gap-2 mb-2">
                <h3 className="flex-1 min-w-0 font-black text-sm text-[var(--text)] line-clamp-1">
                    {title}</h3>
                {status && (
                    <span className="rounded-full bg-[var(--primary)]/10 text-[var(--primary)] px-2 py-0.5 text-[11px] font-black">
                        {status}</span>
                )}
            </div>
            <div className="text-sm text-[var(--text-muted)] space-y-1">
                {children}</div>
            {actions && (
                <div className="flex flex-wrap gap-2 mt-3">{actions}</div>
            )}
        </article>
    );
}

const fmtDate = (iso) => {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
};

export default function TrustPage() {
    const { user, loading } = useAuth();
    const { country: activeCountry } = useCountry();
    const nav = useNavigate();
    const [params, setParams] = useSearchParams();
    const tab = TABS.some(([k]) => k === params.get("tab"))
        ? params.get("tab") : "ratings";
    const [data, setData] = useState(null);
    const [deals, setDeals] = useState([]);
    const [busyId, setBusyId] = useState("");
    const [pinShown, setPinShown] = useState({});
    const [pinInputs, setPinInputs] = useState({});
    const [ratingForms, setRatingForms] = useState({});
    const [licenceForm, setLicenceForm] = useState({
        licence_type: "commercial", licence_number: "",
        expires_at: "",
    });
    const seqRef = useRef(0);

    useEffect(() => {
        if (!loading && !user && tab !== "transparency") {
            nav("/login");
        }
    }, [loading, user, tab, nav]);

    const load = useCallback(() => {
        const seq = ++seqRef.current;
        setData(null);
        const done = (value) => {
            if (seqRef.current === seq) setData(value);
        };
        if (tab === "transparency") {
            api.get("/trust/transparency", {
                params: { country_code: activeCountry || undefined },
            }).then(({ data: d }) => done(d))
                .catch(() => done(null));
            return;
        }
        if (!user) return;
        const endpoint = {
            ratings: "/deal-ratings/mine",
            seriousness: "/users/me/seriousness",
            verification: "/users/me/verification",
            "seller-offers": "/seller-offers/mine",
        }[tab];
        api.get(endpoint).then(({ data: d }) => done(d))
            .catch(() => done(null));
        if (tab === "ratings") {
            api.get("/deal-confirmations/mine")
                .then(({ data: d }) => {
                    if (seqRef.current === seq) {
                        setDeals((d?.items || []).filter(
                            (x) => x.status === "confirmed"));
                    }
                }).catch(() => setDeals([]));
        }
    }, [user, tab, activeCountry]);

    useEffect(() => { load(); }, [load]);

    const act = async (id, run, successKey) => {
        setBusyId(id);
        try {
            const result = await run();
            toast.success(tr(successKey || "تم التحديث"));
            load();
            return result;
        } catch (err) {
            toast.error(formatApiError(err.response?.data?.detail)
                || tr("تعذر التحديث"));
            return null;
        } finally { setBusyId(""); }
    };

    const mintPin = async (deal) => {
        const result = await act(deal.id, async () => {
            const { data: d } = await api.post(
                `/deal-confirmations/${deal.id}/delivery-pin`, {});
            setPinShown((prev) => ({ ...prev, [deal.id]: d.pin }));
            return d;
        }, "أُنشئ رمز التسليم — شاركه عند التسليم فقط");
        return result;
    };

    const submitRating = (awaiting) => {
        const form = ratingForms[awaiting.deal_id] || {};
        act(awaiting.deal_id, () => api.post(
            `/deal-confirmations/${awaiting.deal_id}/blind-rating`, {
                stars: Number(form.stars || 5),
                comment: form.comment || "",
                would_deal_again: form.would_deal_again ?? null,
            }), "أُرسل تقييمك مخفيًا");
    };

    return (
        <main className="max-w-3xl mx-auto px-3 sm:px-6 py-5 pb-24 font-arabic">
            <h1 className="flex items-center gap-2 text-xl font-black text-[var(--text)] mb-1">
                <ShieldCheck className="w-6 h-6 text-[var(--primary)]" />
                {tr("مركز الثقة")}
            </h1>
            <p className="text-sm text-[var(--text-muted)] mb-4">
                {tr("تقييم أعمى بعد تأكيد التسليم، وسجل جدية مفسَّر، ومستويات توثيق صادقة — والدفع دائمًا خارج المنصة بين الطرفين.")}
            </p>
            <div className="flex gap-2 overflow-x-auto pb-2 mb-4"
                role="tablist">
                {TABS.map(([key, label]) => (
                    <button key={key} type="button" role="tab"
                        aria-selected={tab === key}
                        onClick={() => setParams({ tab: key })}
                        className={`shrink-0 rounded-full px-4 py-2 text-sm font-black min-h-11 ${tab === key ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "border border-[var(--border)] text-[var(--text)]"}`}>
                        {tr(label)}
                    </button>
                ))}
            </div>

            {data === null && tab !== "ratings" ? (
                <p className="text-sm text-[var(--text-muted)]">
                    {tr("جارٍ التحميل...")}</p>
            ) : null}

            {tab === "ratings" && (
                <div className="space-y-4">
                    <section>
                        <h2 className="font-black text-[var(--text)] mb-2">
                            {tr("صفقات مؤكدة — التسليم والتقييم")}</h2>
                        {deals.length === 0 ? (
                            <p className="text-sm text-[var(--text-muted)]">
                                {tr("لا صفقات مؤكدة من الطرفين بعد. أكّد سعر البيع مع الطرف الآخر أولًا من صفحة الحزم والحجز.")}
                            </p>
                        ) : (
                            <div className="space-y-3">
                                {deals.map((deal) => (
                                    <Card key={deal.id}
                                        title={deal.listing_title}
                                        status={deal.delivery?.state === "delivered"
                                            ? tr("التسليم مؤكد")
                                            : tr("بانتظار تأكيد التسليم")}
                                        actions={<>
                                            {deal.delivery?.state !== "delivered" && (<>
                                                <button className={btnPrimary}
                                                    disabled={busyId === deal.id}
                                                    onClick={() => mintPin(deal)}>
                                                    {tr("إنشاء رمز تسليم")}</button>
                                                <span className="flex gap-2">
                                                    <input inputMode="numeric"
                                                        dir="ltr" maxLength={6}
                                                        value={pinInputs[deal.id] || ""}
                                                        onChange={(e) => setPinInputs(
                                                            (p) => ({ ...p, [deal.id]: e.target.value }))}
                                                        placeholder="000000"
                                                        aria-label={tr("رمز التسليم")}
                                                        className="w-28 bg-[var(--surface-elevated)] rounded-xl px-3 py-2 border border-[var(--border)] text-[var(--text)]" />
                                                    <button className={btn}
                                                        disabled={busyId === deal.id
                                                            || !(pinInputs[deal.id] || "").trim()}
                                                        onClick={() => act(deal.id, () => api.post(
                                                            `/deal-confirmations/${deal.id}/delivery-confirm`,
                                                            { pin: pinInputs[deal.id] }),
                                                            "تأكد التسليم — قيّم الآن تقييمًا أعمى")}>
                                                        {tr("تأكيد التسليم بالرمز")}</button>
                                                </span>
                                            </>)}
                                        </>}>
                                        {pinShown[deal.id] && (
                                            <p>{tr("رمز التسليم (يظهر مرة واحدة — شاركه عند التسليم فقط)")}:
                                                {" "}<b dir="ltr" className="text-[var(--text)] text-lg">
                                                    {pinShown[deal.id]}</b></p>
                                        )}
                                        <p>{tr("من ينشئ الرمز يسلّمه للطرف الآخر عند المقابلة، والطرف الآخر يدخله لتأكيد التسليم. الرمز إيصال تسليم فقط — المنصة لا تحتفظ بأي مبلغ.")}</p>
                                        {deal.delivery?.blind_rating_open && (
                                            <p>{tr("نافذة التقييم الأعمى مفتوحة حتى")}:
                                                {" "}{fmtDate(deal.delivery.blind_rating_closes_at)}</p>
                                        )}
                                    </Card>
                                ))}
                            </div>
                        )}
                    </section>
                    {(data?.awaiting_my_rating || []).length > 0 && (
                        <section>
                            <h2 className="font-black text-[var(--text)] mb-2">
                                {tr("بانتظار تقييمك الأعمى")}</h2>
                            <div className="space-y-3">
                                {data.awaiting_my_rating.map((item) => {
                                    const form = ratingForms[item.deal_id] || {};
                                    return (
                                        <Card key={item.deal_id}
                                            title={item.listing_title}
                                            actions={
                                                <button className={btnPrimary}
                                                    disabled={busyId === item.deal_id}
                                                    onClick={() => submitRating(item)}>
                                                    {tr("إرسال التقييم المخفي")}</button>
                                            }>
                                            <p>{tr("تقييمك مخفي حتى يقيّم الطرف الآخر أو تنتهي النافذة، ولا يمكن تعديله بعد الإرسال.")}</p>
                                            <div className="flex gap-1 py-1"
                                                role="radiogroup"
                                                aria-label={tr("النجوم")}>
                                                {[1, 2, 3, 4, 5].map((n) => (
                                                    <button key={n} type="button"
                                                        aria-label={`${n}`}
                                                        onClick={() => setRatingForms(
                                                            (p) => ({ ...p, [item.deal_id]: { ...form, stars: n } }))}
                                                        className="min-w-11 min-h-11 flex items-center justify-center">
                                                        <Star className={`w-6 h-6 ${n <= (form.stars || 5) ? "text-amber-500 fill-amber-500" : "text-[var(--text-muted)]"}`} />
                                                    </button>
                                                ))}
                                            </div>
                                            <textarea aria-label={tr("تعليقك (اختياري — دون بيانات تواصل)")} rows={2} maxLength={500}
                                                value={form.comment || ""}
                                                onChange={(e) => setRatingForms(
                                                    (p) => ({ ...p, [item.deal_id]: { ...form, comment: e.target.value } }))}
                                                placeholder={tr("تعليقك (اختياري — دون بيانات تواصل)")}
                                                className={inputCls} />
                                            <label className="flex items-center gap-2 text-sm text-[var(--text)]">
                                                <input type="checkbox" className="w-5 h-5"
                                                    checked={Boolean(form.would_deal_again)}
                                                    onChange={(e) => setRatingForms(
                                                        (p) => ({ ...p, [item.deal_id]: { ...form, would_deal_again: e.target.checked } }))} />
                                                {tr("أتعامل معه مجددًا")}
                                            </label>
                                        </Card>
                                    );
                                })}
                            </div>
                        </section>
                    )}
                    <section>
                        <h2 className="font-black text-[var(--text)] mb-2">
                            {tr("تقييماتي الأعمى")}</h2>
                        {(data?.items || []).length === 0 ? (
                            <p className="text-sm text-[var(--text-muted)]">
                                {tr("لا تقييمات أعمى بعد")}</p>
                        ) : (
                            <div className="space-y-3">
                                {data.items.map((item) => (
                                    <Card key={item.id}
                                        title={item.listing_title}
                                        status={tr(labelOf(
                                            BLIND_RATING_STATUS_LABELS,
                                            item.status) || "")}>
                                        <p>{item.mine
                                            ? tr("تقييمك للطرف الآخر")
                                            : tr("تقييم الطرف الآخر لك")}
                                            {item.stars != null
                                                ? ` · ${item.stars} ★` : ""}</p>
                                        {item.comment && <p>{item.comment}</p>}
                                    </Card>
                                ))}
                            </div>
                        )}
                    </section>
                </div>
            )}

            {tab === "seriousness" && data && (
                <div className="space-y-4">
                    <Card title={tr("نتيجة الجدية")}
                        status={data.available
                            ? tr(labelOf(SERIOUSNESS_LEVEL_LABELS,
                                data.level) || "")
                            : tr("بيانات غير كافية بعد")}>
                        {data.available ? (
                            <p><b className="text-[var(--text)] text-2xl">
                                {data.score}</b> / 100
                                {" · "}{data.positive_events}{" "}
                                {tr("حدث إيجابي")}{" · "}
                                {data.negative_events}{" "}
                                {tr("حدث سلبي")}</p>
                        ) : (
                            <p>{tr("تظهر النتيجة بعد تسجيل نتائج كافية (معاينات وعروض وحجوزات وصفقات) — لا نخترع رقمًا قبل ذلك.")}</p>
                        )}
                        <p>{tr("تُحسب من نتائج مسجلة فقط خلال آخر سنة، والأوزان ظاهرة في كل حدث أدناه.")}</p>
                    </Card>
                    <div className="space-y-3">
                        {(data.events || []).map((event) => (
                            <Card key={event.key}
                                title={tr(labelOf(
                                    SERIOUSNESS_EVENT_LABELS,
                                    event.kind) || event.kind)}
                                status={`${event.weight > 0 ? "+" : ""}${event.weight}`}
                                actions={!event.excluded_by_appeal
                                    && event.appeal_status !== "pending"
                                    && event.weight < 0 ? (
                                    <button className={btn}
                                        disabled={busyId === event.key}
                                        onClick={async () => {
                                            const reason = await promptDialog(
                                                tr("سبب الاعتراض على هذا الحدث"));
                                            if (reason) {
                                                act(event.key, () => api.post(
                                                    "/users/me/seriousness/appeals",
                                                    { event_key: event.key, reason }),
                                                    "أُرسل الاعتراض للمراجعة");
                                            }
                                        }}>
                                        {tr("اعتراض على هذا الحدث")}</button>
                                ) : null}>
                                {event.listing_title
                                    && <p>{event.listing_title}</p>}
                                <p>{fmtDate(event.at)}
                                    {event.excluded_by_appeal
                                        ? ` · ${tr("مستبعد باعتراض مقبول")}`
                                        : ""}
                                    {event.appeal_status === "pending"
                                        ? ` · ${tr("الاعتراض قيد المراجعة")}`
                                        : ""}</p>
                            </Card>
                        ))}
                        {(data.events || []).length === 0 && (
                            <p className="text-sm text-[var(--text-muted)]">
                                {tr("لا أحداث مسجلة بعد")}</p>
                        )}
                    </div>
                </div>
            )}

            {tab === "verification" && data && (
                <div className="space-y-4">
                    <Card title={tr("مستوى التوثيق الحالي")}
                        status={tr(labelOf(VERIFICATION_TIER_LABELS,
                            data.tier) || "")}>
                        <p>{tr("كل مستوى يظهر بحالته الحقيقية: الموثّق فُحص فعلًا، والمُعلن كتبه البائع ولم يُفحص بعد — لا نعرض المُعلن كأنه موثّق أبدًا.")}</p>
                    </Card>
                    <div className="space-y-3">
                        {(data.levels || []).map((level) => (
                            <Card key={level.key}
                                title={tr(labelOf(
                                    VERIFICATION_LEVEL_LABELS,
                                    level.key) || level.key)}
                                status={tr(labelOf(
                                    VERIFICATION_STATUS_LABELS,
                                    level.status) || level.status)}>
                                {level.key === "licence"
                                    && level.number_masked && (
                                    <p dir="ltr">{level.number_masked}</p>
                                )}
                                {level.expires_at && (
                                    <p>{tr("ينتهي")}:{" "}
                                        {fmtDate(level.expires_at)}</p>
                                )}
                            </Card>
                        ))}
                    </div>
                    <form className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3"
                        onSubmit={(e) => {
                            e.preventDefault();
                            act("licence", () => api.post(
                                "/users/me/licence-declaration", {
                                    licence_type: licenceForm.licence_type,
                                    licence_number: licenceForm.licence_number,
                                    expires_at: licenceForm.expires_at
                                        ? new Date(licenceForm.expires_at).toISOString()
                                        : null,
                                }), "سُجّل الترخيص كمُعلن — بانتظار التحقق");
                        }}>
                        <h2 className="font-black text-[var(--text)]">
                            {tr("إعلان ترخيص تجاري/مهني")}</h2>
                        <p className="text-sm text-[var(--text-muted)]">
                            {tr("يُحفظ الرقم مقنّعًا فقط ويظهر كمُعلن حتى تتحقق منه الإدارة من جهة الإصدار.")}</p>
                        <select value={licenceForm.licence_type}
                            onChange={(e) => setLicenceForm(
                                (f) => ({ ...f, licence_type: e.target.value }))}
                            className={inputCls}
                            aria-label={tr("نوع الترخيص")}>
                            {Object.entries(LICENCE_TYPE_LABELS)
                                .map(([key, label]) => (
                                    <option key={key} value={key}>
                                        {tr(label)}</option>
                                ))}
                        </select>
                        <input aria-label={tr("رقم الترخيص")} required dir="ltr" maxLength={60}
                            value={licenceForm.licence_number}
                            onChange={(e) => setLicenceForm(
                                (f) => ({ ...f, licence_number: e.target.value }))}
                            placeholder={tr("رقم الترخيص")}
                            className={inputCls} />
                        <label className="block text-sm font-bold text-[var(--text)]">
                            {tr("تاريخ انتهاء الترخيص (اختياري)")}
                            <input type="date"
                                value={licenceForm.expires_at}
                                onChange={(e) => setLicenceForm(
                                    (f) => ({ ...f, expires_at: e.target.value }))}
                                className={inputCls} />
                        </label>
                        <button className={btnPrimary}
                            disabled={busyId === "licence"}>
                            {tr("تسجيل الترخيص كمُعلن")}</button>
                        <button type="button" disabled={busyId === "licence"}
                            onClick={() => act("licence", () => api.delete(
                                "/users/me/licence-declaration"),
                                tr("حُذف إعلان الترخيص"))}
                            className={btn}>
                            {tr("حذف إعلان الترخيص")}</button>
                    </form>
                </div>
            )}

            {tab === "seller-offers" && data && (
                <div className="space-y-3">
                    {(data.items || []).length === 0 ? (
                        <p className="text-sm text-[var(--text-muted)]">
                            {tr("لا عروض خاصة من بائعين بعد — تصلك عندما يرسل بائع عرضًا للمهتمين بإعلانه")}</p>
                    ) : data.items.map((item) => (
                        <Card key={item.id} title={item.listing_title}
                            status={tr(labelOf(
                                SELLER_OFFER_STATUS_LABELS,
                                item.status) || "")}
                            actions={<>
                                <Link className={btn}
                                    to={`/listing/${item.listing_id}`}>
                                    {tr("عرض الإعلان")}</Link>
                                {item.status === "pending"
                                    && item.role === "buyer" && (<>
                                    <button className={btnPrimary}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(
                                            `/seller-offers/${item.id}/respond`,
                                            { action: "accept" }),
                                            "قُبل العرض — اتفقا على التسليم والدفع خارج المنصة")}>
                                        {tr("قبول العرض")}</button>
                                    <button className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(
                                            `/seller-offers/${item.id}/respond`,
                                            { action: "reject" }))}>
                                        {tr("رفض")}</button>
                                </>)}
                                {item.status === "pending"
                                    && item.role === "seller" && (
                                    <button className={btn}
                                        disabled={busyId === item.id}
                                        onClick={() => act(item.id, () => api.post(
                                            `/seller-offers/${item.id}/respond`,
                                            { action: "cancel" }))}>
                                        {tr("إلغاء العرض")}</button>
                                )}
                            </>}>
                            <p>{tr("سعر العرض الخاص")}:{" "}
                                <b className="text-[var(--text)]">
                                    {Number(item.amount).toLocaleString()}
                                    {" "}{item.currency_code || ""}</b>
                                {" · "}{tr("بدلًا من")}{" "}
                                {Number(item.asking_price).toLocaleString()}
                                {" "}({item.discount_percent}٪ {tr("خصم")})</p>
                            {item.message && <p>{item.message}</p>}
                            <p>{tr("ينتهي")}: {fmtDate(item.expires_at)}
                                {" · "}{tr("الدفع خارج المنصة بين الطرفين")}</p>
                        </Card>
                    ))}
                </div>
            )}

            {tab === "transparency" && data && (
                <div className="space-y-4">
                    <p className="text-sm text-[var(--text-muted)]">
                        {tr("أرقام حقيقية من نتائج مسجلة في دولتك خلال آخر ٩٠ يومًا. المعدلات التي لا تملك عينة كافية تظهر كغير متاحة — لا نقدّرها ولا نكملها من دولة أخرى.")}
                    </p>
                    <div className="grid grid-cols-2 gap-3">
                        {Object.entries(data.counts || {})
                            .map(([key, value]) => (
                                <Card key={key}
                                    title={tr(COUNT_LABELS[key] || key)}>
                                    <p><b className="text-[var(--text)] text-xl">
                                        {Number(value).toLocaleString()}</b></p>
                                </Card>
                            ))}
                    </div>
                    <div className="space-y-3">
                        {(data.metrics || []).map((metric) => (
                            <Card key={metric.key}
                                title={tr(labelOf(
                                    TRANSPARENCY_METRIC_LABELS,
                                    metric.key) || metric.key)}
                                status={metric.available
                                    ? tr("متاح")
                                    : tr("عينة غير كافية بعد")}>
                                {metric.available ? (
                                    <p><b className="text-[var(--text)]">
                                        {metric.key.endsWith("_rate")
                                            || metric.key.endsWith("_share")
                                            ? `${Math.round(metric.value * 1000) / 10}٪`
                                            : metric.value}</b>
                                        {" · "}{tr("العينة")}: {metric.sample}</p>
                                ) : (
                                    <p>{tr("يظهر عند بلوغ العينة الحد الأدنى")}:
                                        {" "}{metric.gate_min_sample}</p>
                                )}
                            </Card>
                        ))}
                    </div>
                </div>
            )}
        </main>
    );
}

const COUNT_LABELS = {
    active_listings: "إعلانات نشطة", // i18n-data: tr() key
    active_sellers: "بائعون نشطون", // i18n-data: tr() key
    confirmed_deals: "صفقات مؤكدة من الطرفين", // i18n-data: tr() key
    delivered_deals: "صفقات تأكد تسليمها بالرمز", // i18n-data: tr() key
    revealed_blind_ratings: "تقييمات أعمى ظهرت", // i18n-data: tr() key
    auto_rejected_offers: "عروض رُفضت تلقائيًا تحت الحد الأدنى", // i18n-data: tr() key
    fresh_possession_badges: "شارات حيازة حديثة", // i18n-data: tr() key
    closed_reports: "بلاغات أُغلقت", // i18n-data: tr() key
};
