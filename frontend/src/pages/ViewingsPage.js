import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Icon } from "../components/ui";
import { toast } from "sonner";
import api, { formatApiError } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import SessionUnknownCard from "@/components/account/SessionUnknownCard";
import { useCountry } from "@/contexts/CountryContext";
import { tr } from "@/contexts/I18nContext";
import { SafetyTipsList, SafeMeetingChecklist } from "@/components/listings/TrustBits";
import { VIEWING_STATUS_LABELS, labelOf } from "@/lib/trust";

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


const BAD_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
const field = (o, k) => { try { return o == null ? undefined : o[k]; } catch (_) { return undefined; } };
const cleanText = (v, max) => {
    const s = typeof v === "string" ? v
        : typeof v === "number" && Number.isFinite(v) ? String(v) : "";
    return s.replace(BAD_CHARS, "").slice(0, max);
};
const safeId = (v) => {
    if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? v : null;
    if (typeof v !== "string") return null;
    const s = v.trim();
    return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(s)
        && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null;
};
const strictCount = (v, fallback = 0) => {
    const n = typeof v === "number" ? v
        : typeof v === "string" && /^\d{1,15}$/.test(v.trim()) ? Number(v.trim()) : NaN;
    return Number.isFinite(n) && n >= 0 ? Math.min(1000000000, Math.floor(n)) : fallback;
};
const safeCountry = (v) => (typeof v === "string" && /^[A-Za-z]{2}$/.test(v.trim())
    ? v.trim().toUpperCase() : "");
const errorText = (e, fallback) => {
    const detail = field(field(field(e, "response"), "data"), "detail");
    let msg = "";
    try { msg = cleanText(formatApiError(detail), 500).trim(); } catch (_) { msg = ""; }
    return msg || cleanText(detail, 500).trim() || fallback;
};
const shallowClean = (row) => {
    let copy;
    try { copy = { ...row }; } catch (_) { return null; }
    for (const k of Object.keys(copy)) {
        const v = copy[k];
        if (typeof v === "string") copy[k] = cleanText(v, 5000);
        else if (Array.isArray(v)) { try { copy[k] = v.slice(0, 50); } catch (_) { copy[k] = []; } }
    }
    return copy;
};
const cleanRows = (items, cleanOne, max) => {
    if (!Array.isArray(items)) return [];
    const out = []; const seen = new Set();
    let list; try { list = items.slice(0, max * 2); } catch (_) { return []; }
    for (const item of list) {
        if (out.length >= max) break;
        let row = null;
        try { row = cleanOne(item); } catch (_) { row = null; }
        if (!row || seen.has(String(row.id))) continue;
        seen.add(String(row.id)); out.push(row);
    }
    return out;
};
const validDateText = (v) => {
    const s = cleanText(v, 64).trim();
    if (!s) return "";
    const d = new Date(s);
    return Number.isFinite(d.getTime()) ? s : "";
};

const FILTER_VALUES = new Set(FILTERS.map(([v]) => v));
const ACTION_VALUES = new Set(["respond", "cancel", "complete", "report-no-show"]);
const cleanViewing = (r) => {
    if (!r || typeof r !== "object" || Array.isArray(r)) return null;
    const id = safeId(field(r, "id"));
    if (id == null) return null;
    const copy = shallowClean(r);
    if (!copy) return null;
    const at = validDateText(field(r, "proposed_at"));
    return { ...copy, id,
        listing_id: safeId(field(r, "listing_id")),
        conversation_id: safeId(field(r, "conversation_id")),
        listing_title: cleanText(field(r, "listing_title"), 300),
        place_name: cleanText(field(r, "place_name"), 300),
        note: cleanText(field(r, "note"), 2000),
        status: cleanText(field(r, "status"), 64),
        role: field(r, "role") === "seller" ? "seller" : "buyer",
        is_proposer: field(r, "is_proposer") === true,
        proposed_at: at || null };
};
const cleanTips = (v) => {
    if (!Array.isArray(v)) return null;
    const out = [];
    let list; try { list = v.slice(0, 40); } catch (_) { return null; }
    for (const t of list) {
        const s = cleanText(t, 500).trim();
        if (s) out.push(s);
        if (out.length >= 20) break;
    }
    return out.length ? out : null;
};

export default function ViewingsPage() {
    const { user, loading, sessionState } = useAuth();
    const { country: activeCountry } = useCountry();
    const nav = useNavigate();
    const { id: focusId } = useParams();
    const [items, setItems] = useState(null);
    const [loadError, setLoadError] = useState("");
    const [filter, setFilter] = useState("");
    const [busyId, setBusyId] = useState("");
    const [tips, setTips] = useState(null);
    const seqRef = useRef(0);

    useEffect(() => {
        if (!loading && !user && sessionState === "guest") {
            const target = focusId ? `/viewings/${encodeURIComponent(String(focusId).slice(0, 128))}` : "/viewings";
            nav(`/login?returnTo=${encodeURIComponent(target)}`, { replace: true });
        }
    }, [loading, user, sessionState, nav, focusId]);

    const load = useCallback(() => {
        if (!user) return;
        const seq = ++seqRef.current;
        setLoadError("");
        const cc = safeCountry(activeCountry);
        const status = FILTER_VALUES.has(filter) && filter ? filter : undefined;
        api.get("/viewings/mine", {
            params: { status, limit: 50,
                country_code: cc || undefined },
        }).then((res) => {
            if (seqRef.current !== seq) return;
            const data = field(res, "data");
            setItems(cleanRows(Array.isArray(field(data, "items"))
                ? field(data, "items") : data, cleanViewing, 50));
        }).catch((e) => {
            // P3: a failed load is an error with retry, never a
            // false "no viewings yet" empty state.
            if (seqRef.current === seq) {
                setItems([]);
                setLoadError(errorText(e, tr("تعذر تحميل البيانات")));
            }
        });
    }, [user, filter, activeCountry]);

    useEffect(() => { load(); }, [load]);
    // Notification deep link /viewings/:id — fetch that one viewing
    // and pin it on top (it may sit outside the current filter).
    useEffect(() => {
        const fid = safeId(focusId);
        if (fid == null || !user) return;
        let cancelled = false;
        api.get(`/viewings/${encodeURIComponent(fid)}`).then((res) => {
            if (cancelled) return;
            const data = field(res, "data");
            const one = cleanViewing(field(data, "viewing") || data);
            if (!one) return;
            setItems((prev) => [one,
                ...(Array.isArray(prev) ? prev : [])
                    .filter((v) => String(v.id) !== String(one.id))].slice(0, 50));
        }).catch(() => {});
        return () => { cancelled = true; };
    }, [focusId, user]);
    useEffect(() => {
        let cancelled = false;
        const cc = safeCountry(activeCountry);
        api.get("/viewings/safety-tips", {
            params: { country_code: cc || undefined },
        }).then((res) => { if (!cancelled) setTips(cleanTips(field(field(res, "data"), "tips"))); })
            .catch(() => { if (!cancelled) setTips(null); });
        return () => { cancelled = true; };
    }, [activeCountry]);

    // Literal api.post per action (not `/viewings/${id}/${path}`) so
    // the wiring guard and the linking matrix can see every route
    // this screen calls; a dynamic suffix masked all four actions.
    const act = async (viewing, path, body, successKey) => {
        const vid = safeId(field(viewing, "id"));
        if (vid == null || !ACTION_VALUES.has(path)) return;
        const action = field(body, "action");
        if (path === "respond" && action !== "accept" && action !== "decline") return;
        const payload = path === "respond" ? { action } : {};
        setBusyId(vid);
        try {
            const post = {
                respond: () => api.post(`/viewings/${encodeURIComponent(vid)}/respond`, payload),
                cancel: () => api.post(`/viewings/${encodeURIComponent(vid)}/cancel`, payload),
                complete: () => api.post(`/viewings/${encodeURIComponent(vid)}/complete`, payload),
                "report-no-show": () => api.post(`/viewings/${encodeURIComponent(vid)}/report-no-show`, payload),
            }[path];
            const res = await post();
            const data = field(res, "data");
            toast.success(tr(cleanText(successKey, 200)));
            if (path === "report-no-show"
                && safeId(field(field(data, "report"), "id")) != null) {
                nav("/my-reports");
                return;
            }
            load();
        } catch (e) {
            toast.error(errorText(e, tr("تعذر تنفيذ الإجراء")));
            load();
        } finally { setBusyId(""); }
    };

    const btn = "px-3 py-1.5 rounded-full text-xs font-arabic font-bold border transition-colors disabled:opacity-50";
    const primaryBtn = `${btn} bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]`;
    const ghostBtn = `${btn} bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]`;
    const dangerBtn = `${btn} bg-[var(--danger)]/10 text-[var(--danger)] border-[var(--danger)]/40`;

    if (!user && sessionState === "unknown") return <SessionUnknownCard />;

    return (
        <main className="max-w-3xl mx-auto px-3 sm:px-6 py-4 sm:py-6"
            data-testid="viewings-page">
            <h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)] flex items-center gap-2">
                <Icon name="calendarClock" className="w-6 h-6 text-[var(--primary-text)]" />
                {tr("مواعيد المعاينة")}
            </h1>
            <p className="mt-1 text-sm font-arabic-body text-[var(--text-muted)]">
                {tr("معاينة آمنة في مكان عام قبل أي اتفاق. لا تحوّل مبلغًا مقدمًا أبدًا.")}
            </p>
            <div className="mt-4">
                <SafeMeetingChecklist scope="viewings" />
            </div>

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
            {loadError && (
                <div role="alert" data-testid="viewings-error"
                    className="mt-6 bg-[var(--surface)] border border-[var(--danger)]/40 rounded-3xl p-6 text-center space-y-3">
                    <p className="text-sm font-arabic-body text-[var(--danger)]">{loadError}</p>
                    <button type="button" onClick={load}
                        data-testid="viewings-retry" className={primaryBtn}>
                        {tr("إعادة المحاولة")}
                    </button>
                </div>
            )}
            {!loadError && items?.length === 0 && (
                <div data-testid="viewings-empty"
                    className="mt-6 bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-6 text-center space-y-2">
                    <p className="font-arabic font-bold text-[var(--text)]">
                        {tr("لا مواعيد معاينة بعد")}
                    </p>
                    <p className="text-sm font-arabic-body text-[var(--text-muted)]">
                        {tr("من صفحة أي إعلان اختر «اقترح موعد معاينة» لمقابلة البائع في مكان عام.")}
                    </p>
                    <Link to="/search" data-testid="viewings-empty-cta"
                        className={`${primaryBtn} inline-block`}>
                        {tr("استكشف الإعلانات")}
                    </Link>
                </div>
            )}

            <ul className="mt-4 space-y-3">
                {(items || []).map((v) => {
                    const atDate = v.proposed_at ? new Date(v.proposed_at) : null;
                    const at = atDate && Number.isFinite(atDate.getTime()) ? atDate : null;
                    const past = Boolean(at && at.getTime() <= Date.now());
                    let statusKey = null;
                    try { statusKey = cleanText(labelOf(VIEWING_STATUS_LABELS, v.status), 200) || null; }
                    catch (_) { statusKey = null; }
                    const busy = busyId === v.id;
                    return (
                        <li key={v.id} data-testid={`viewing-${v.id}`}
                            className={`bg-[var(--surface)] border rounded-3xl p-4 space-y-2 ${String(v.id) === String(focusId) ? "border-[var(--primary)] ring-2 ring-[var(--primary)]/30" : "border-[var(--border)]"}`}>
                            <div className="flex flex-wrap items-center gap-2">
                                <Link to={v.listing_id != null ? `/listing/${encodeURIComponent(v.listing_id)}` : "/"}
                                    className="font-arabic font-bold text-sm text-[var(--text)] hover:text-[var(--primary-text)]">
                                    {v.listing_title || tr("إعلان")}
                                </Link>
                                <span className="text-[12px] font-arabic font-bold px-2 py-0.5 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-[var(--text-muted)]">
                                    {statusKey ? tr(statusKey) : v.status}
                                </span>
                                <span className="text-[12px] font-arabic-body text-[var(--text-muted)]">
                                    {v.role === "seller"
                                        ? tr("أنت البائع") : tr("أنت المشتري")}
                                </span>
                            </div>
                            <p className="text-sm font-arabic-body text-[var(--text)] flex flex-wrap items-center gap-x-3 gap-y-1">
                                <span className="inline-flex items-center gap-1">
                                    <Icon name="calendarClock" className="w-4 h-4 text-[var(--primary-text)]" />
                                    {at ? at.toLocaleString() : ""}
                                </span>
                                <span className="inline-flex items-center gap-1">
                                    <Icon name="pin" className="w-4 h-4 text-[var(--primary-text)]" />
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
                    className="text-xs font-arabic font-bold text-[var(--primary-text)] hover:underline">
                    {tr("مركز السلامة")}
                </Link>
            </section>
        </main>
    );
}
