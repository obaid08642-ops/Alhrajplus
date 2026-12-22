import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CalendarClock, MapPin } from "lucide-react";
import { toast } from "sonner";
import api, { formatApiError } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useCountry } from "@/contexts/CountryContext";
import { tr } from "@/contexts/I18nContext";
import { SafetyTipsList } from "@/components/listings/TrustBits";
import { VIEWING_STATUS_LABELS, labelOf } from "@/lib/trust";
import { StakePanel } from "@/components/NovelBits";

// Batch 4: safe-meeting viewings — my proposals (both roles),
// respond/cancel/complete/report-no-show. No payments anywhere in
// this flow; a no-show report joins the closed report loop and the
// reporter follows it in /my-reports. No public score exists.

const FILTERS = [
    ["", "الكل"], // i18n-data: tr() key
    ["proposed", "بانتظار الرد"], // i18n-data: tr() key
    ["accepted", "مقبول"], // i18n-data: tr() key
    ["completed", "تمت المعاينة"], // i18n-data: tr() key
];

export default function ViewingsPage() {
    const { user, loading } = useAuth();
    const { country: activeCountry } = useCountry();
    const nav = useNavigate();
    const { id: focusId } = useParams();
    const [items, setItems] = useState(null);
    const [filter, setFilter] = useState("");
    const [busyId, setBusyId] = useState("");
    const [tips, setTips] = useState(null);
    const seqRef = useRef(0);

    useEffect(() => {
        if (!loading && !user) nav("/login");
    }, [loading, user, nav]);

    const load = useCallback(() => {
        if (!user) return;
        const seq = ++seqRef.current;
        api.get("/viewings/mine", {
            params: { status: filter || undefined, limit: 50,
                country_code: activeCountry || undefined },
        }).then(({ data }) => {
            if (seqRef.current !== seq) return;
            setItems(Array.isArray(data?.items) ? data.items
                : (Array.isArray(data) ? data : []));
        }).catch(() => {
            if (seqRef.current === seq) setItems([]);
        });
    }, [user, filter, activeCountry]);

    useEffect(() => { load(); }, [load]);
    // Notification deep link /viewings/:id — fetch that one viewing
    // and pin it on top (it may sit outside the current filter).
    useEffect(() => {
        if (!focusId || !user) return;
        api.get(`/viewings/${focusId}`).then(({ data }) => {
            const one = data?.viewing || data;
            if (!one?.id) return;
            setItems((prev) => [one,
                ...(prev || []).filter((v) => v.id !== one.id)]);
        }).catch(() => {});
    }, [focusId, user]);
    useEffect(() => {
        api.get("/viewings/safety-tips", {
            params: { country_code: activeCountry || undefined },
        }).then(({ data }) => setTips(data?.tips || null))
            .catch(() => setTips(null));
    }, [activeCountry]);

    // Literal api.post per action (not `/viewings/${id}/${path}`) so
    // the wiring guard and the linking matrix can see every route
    // this screen calls; a dynamic suffix masked all four actions.
    const act = async (viewing, path, body, successKey) => {
        setBusyId(viewing.id);
        try {
            const post = {
                respond: () => api.post(`/viewings/${viewing.id}/respond`, body || {}),
                cancel: () => api.post(`/viewings/${viewing.id}/cancel`, body || {}),
                complete: () => api.post(`/viewings/${viewing.id}/complete`, body || {}),
                "report-no-show": () => api.post(`/viewings/${viewing.id}/report-no-show`, body || {}),
            }[path];
            if (!post) return;
            const { data } = await post();
            toast.success(tr(successKey));
            if (path === "report-no-show" && data?.report?.id) {
                nav("/my-reports");
                return;
            }
            load();
        } catch (e) {
            toast.error(formatApiError(e.response?.data?.detail)
                || tr("تعذر تنفيذ الإجراء"));
            load();
        } finally { setBusyId(""); }
    };

    const btn = "px-3 py-1.5 rounded-full text-xs font-arabic font-bold border transition-colors disabled:opacity-50";
    const primaryBtn = `${btn} bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]`;
    const ghostBtn = `${btn} bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]`;
    const dangerBtn = `${btn} bg-red-500/10 text-red-600 border-red-500/40`;

    return (
        <main className="max-w-3xl mx-auto px-3 sm:px-6 py-4 sm:py-6"
            data-testid="viewings-page">
            <h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)] flex items-center gap-2">
                <CalendarClock className="w-6 h-6 text-[var(--primary)]" />
                {tr("مواعيد المعاينة")}
            </h1>
            <p className="mt-1 text-sm font-arabic-body text-[var(--text-muted)]">
                {tr("معاينة آمنة في مكان عام قبل أي اتفاق. لا تحوّل مبلغًا مقدمًا أبدًا.")}
            </p>

            <div className="flex flex-wrap gap-1.5 mt-4">
                {FILTERS.map(([value, label]) => (
                    <button key={value || "all"} type="button"
                        data-testid={`viewings-filter-${value || "all"}`}
                        aria-pressed={filter === value}
                        onClick={() => setFilter(value)}
                        className={filter === value ? primaryBtn : ghostBtn}>
                        {tr(label)}
                    </button>
                ))}
            </div>

            {items === null && (
                <p className="mt-6 text-sm font-arabic-body text-[var(--text-muted)]">
                    {tr("جاري التحميل...")}
                </p>
            )}
            {items?.length === 0 && (
                <div data-testid="viewings-empty"
                    className="mt-6 bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-6 text-center space-y-2">
                    <p className="font-arabic font-bold text-[var(--text)]">
                        {tr("لا مواعيد معاينة بعد")}
                    </p>
                    <p className="text-sm font-arabic-body text-[var(--text-muted)]">
                        {tr("من صفحة أي إعلان اختر «اقترح موعد معاينة» لمقابلة البائع في مكان عام.")}
                    </p>
                </div>
            )}

            <ul className="mt-4 space-y-3">
                {(items || []).map((v) => {
                    const at = v.proposed_at
                        ? new Date(v.proposed_at) : null;
                    const past = at && at.getTime() <= Date.now();
                    const statusKey = labelOf(VIEWING_STATUS_LABELS, v.status);
                    const busy = busyId === v.id;
                    return (
                        <li key={v.id} data-testid={`viewing-${v.id}`}
                            className={`bg-[var(--surface)] border rounded-3xl p-4 space-y-2 ${v.id === focusId ? "border-[var(--primary)] ring-2 ring-[var(--primary)]/30" : "border-[var(--border)]"}`}>
                            <div className="flex flex-wrap items-center gap-2">
                                <Link to={`/listing/${v.listing_id}`}
                                    className="font-arabic font-black text-sm text-[var(--text)] hover:text-[var(--primary)]">
                                    {v.listing_title || tr("إعلان")}
                                </Link>
                                <span className="text-[11px] font-arabic font-bold px-2 py-0.5 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-[var(--text-muted)]">
                                    {statusKey ? tr(statusKey) : v.status}
                                </span>
                                <span className="text-[11px] font-arabic-body text-[var(--text-muted)]">
                                    {v.role === "seller"
                                        ? tr("أنت البائع") : tr("أنت المشتري")}
                                </span>
                            </div>
                            <p className="text-sm font-arabic-body text-[var(--text)] flex flex-wrap items-center gap-x-3 gap-y-1">
                                <span className="inline-flex items-center gap-1">
                                    <CalendarClock className="w-4 h-4 text-[var(--primary)]" />
                                    {at ? at.toLocaleString() : ""}
                                </span>
                                <span className="inline-flex items-center gap-1">
                                    <MapPin className="w-4 h-4 text-[var(--primary)]" />
                                    {v.place_name}
                                </span>
                            </p>
                            {v.note && (
                                <p className="text-xs font-arabic-body text-[var(--text-muted)]">
                                    {v.note}
                                </p>
                            )}
                            <div className="flex flex-wrap gap-1.5 pt-1">
                                {v.status === "proposed" && !v.is_proposer && !past && (
                                    <>
                                        <button type="button" disabled={busy}
                                            data-testid={`viewing-accept-${v.id}`}
                                            className={primaryBtn}
                                            onClick={() => act(v, "respond",
                                                { action: "accept" },
                                                "تم قبول موعد المعاينة")}> // i18n-data: t() key
                                            {tr("قبول")}
                                        </button>
                                        <button type="button" disabled={busy}
                                            data-testid={`viewing-decline-${v.id}`}
                                            className={dangerBtn}
                                            onClick={() => act(v, "respond",
                                                { action: "decline" },
                                                "تم رفض موعد المعاينة")}> // i18n-data: t() key
                                            {tr("رفض")}
                                        </button>
                                    </>
                                )}
                                {["proposed", "accepted"].includes(v.status) && !past && (
                                    <button type="button" disabled={busy}
                                        data-testid={`viewing-cancel-${v.id}`}
                                        className={ghostBtn}
                                        onClick={() => act(v, "cancel", {},
                                            "تم إلغاء الموعد")}> // i18n-data: t() key
                                        {tr("إلغاء الموعد")}
                                    </button>
                                )}
                                {v.status === "accepted" && past && (
                                    <>
                                        <button type="button" disabled={busy}
                                            data-testid={`viewing-complete-${v.id}`}
                                            className={primaryBtn}
                                            onClick={() => act(v, "complete", {},
                                                "سُجّلت المعاينة كمكتملة")}> // i18n-data: t() key
                                            {tr("تمت المعاينة")}
                                        </button>
                                        <button type="button" disabled={busy}
                                            data-testid={`viewing-noshow-${v.id}`}
                                            className={dangerBtn}
                                            onClick={() => act(v, "report-no-show",
                                                {}, "تم إرسال بلاغ عدم الحضور")}> // i18n-data: t() key
                                            {tr("لم يحضر الطرف الآخر")}
                                        </button>
                                    </>
                                )}
                                {v.conversation_id && (
                                    <Link to="/chat" className={ghostBtn}>
                                        {tr("المحادثة")}
                                    </Link>
                                )}
                            </div>
                            <StakePanel viewing={v} onChanged={load} />
                        </li>
                    );
                })}
            </ul>

            <section className="mt-6 bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-4 space-y-3">
                <h2 className="font-arabic font-bold text-[var(--text)]">
                    {tr("نصائح معاينة آمنة")}
                </h2>
                <SafetyTipsList tips={tips} />
                <Link to="/safety"
                    className="text-xs font-arabic font-bold text-[var(--primary)] hover:underline">
                    {tr("مركز السلامة")}
                </Link>
            </section>
        </main>
    );
}
