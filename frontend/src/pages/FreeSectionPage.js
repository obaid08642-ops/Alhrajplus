import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useCountry } from "@/contexts/CountryContext";
import { tr } from "@/contexts/I18nContext";
import ListingCard from "@/components/listings/ListingCard";
import CityPicker from "@/components/CityPicker";
import { CLAIM_STATUS_LABELS, GIVEAWAY_KIND_LABELS } from "@/lib/freeGrowth";
import { resolvePageCountry } from "@/lib/countryCode";
import { PageSEO } from "@/components/SEO";
import useFocusTrap from "@/hooks/useFocusTrap";

// S32b (U-083): free / giveaway / reuse section. Intentional zero
// price only, country-isolated, claim with a no-resale pledge.
const KINDS = ["", "giveaway", "reuse", "donation"];

export default function FreeSectionPage() {
    const { user } = useAuth();
    const { country } = useCountry();
    const navigate = useNavigate();
    const cc = resolvePageCountry(country);
    const [kind, setKind] = useState("");
    const [city, setCity] = useState("");
    const [items, setItems] = useState([]);
    const [facets, setFacets] = useState({});
    const [loading, setLoading] = useState(true);
    const [pledgeFor, setPledgeFor] = useState(null);
    const [pledge, setPledge] = useState(false);
    const [busy, setBusy] = useState(false);
    const [claims, setClaims] = useState([]);
    const [points, setPoints] = useState(null);

    const loadSeq = useRef(0);
    const load = useCallback(async () => {
        const seq = ++loadSeq.current;
        if (!cc) { setLoading(true); return; }
        setLoading(true);
        try {
            const params = { country_code: cc };
            if (kind) params.kind = kind;
            if (city.trim()) params.city = city.trim();
            const { data } = await api.get("/free-section", { params });
            if (seq !== loadSeq.current) return;
            setItems(Array.isArray(data?.items) ? data.items : []);
            setFacets(data?.facets || {});
        } catch (_) {
            if (seq !== loadSeq.current) return;
            setItems([]);
            toast.error(tr("تعذر تحميل القسم المجاني"));
        } finally { if (seq === loadSeq.current) setLoading(false); }
    }, [cc, kind, city]);

    useEffect(() => { load(); }, [load]);
    // A city picked in the previous browsing country must not filter
    // the new country's free section into an empty result.
    const prevCc = useRef(cc);
    useEffect(() => {
        if (prevCc.current && cc && prevCc.current !== cc) setCity("");
        if (cc) prevCc.current = cc;
    }, [cc]);

    // My giveaway claims (as giver and as claimer) + suggested
    // public meeting-point types; both need an account.
    const loadClaims = useCallback(async () => {
        if (!user) { setClaims([]); setPoints(null); return; }
        try {
            const { data } = await api.get("/giveaway/claims/mine",
                { params: { country_code: cc } });
            setClaims(Array.isArray(data?.items) ? data.items : []);
        } catch (_) { setClaims([]); }
        try {
            const { data } = await api.get("/viewings/meeting-points",
                { params: { country_code: cc } });
            setPoints(data);
        } catch (_) { setPoints(null); }
    }, [cc, user]);
    useEffect(() => { loadClaims(); }, [loadClaims]);

    const decide = async (claim, action) => {
        if (busy) return;
        setBusy(true);
        try {
            await api.post(
                `/giveaway/claims/${encodeURIComponent(claim.id)}/decide`,
                { action, country_code: cc });
            toast.success(tr("تم حسم الطلب"));
            loadClaims(); load();
        } catch (e) {
            toast.error(e?.response?.data?.detail || tr("تعذر تنفيذ الإجراء"));
        } finally { setBusy(false); }
    };

    const claim = async () => {
        if (!pledgeFor || !pledge || busy) return;
        setBusy(true);
        try {
            await api.post(`/listings/${encodeURIComponent(pledgeFor)}/giveaway/claim`,
                { pledge_no_resale: true, country_code: cc });
            toast.success(tr("تم إرسال طلبك — سيصلك رد المعطي"));
            setPledgeFor(null); setPledge(false); loadClaims();
        } catch (e) {
            toast.error(e?.response?.data?.detail || tr("تعذر تنفيذ الإجراء"));
        } finally { setBusy(false); }
    };

    return (
        <main className="max-w-6xl mx-auto px-4 py-6" data-testid="free-section-page">
            <PageSEO path="/free"
                title={tr("القسم المجاني — عطاء وإعادة استخدام")}
                description={tr("أشياء مجانية للعطاء وإعادة الاستخدام في دولتك، بلا دفع ولا رسوم، والاستلام بالاتفاق المباشر في مكان عام.")} />
            <h1 className="text-2xl font-arabic font-black text-[var(--text)]">
                {tr("القسم المجاني — عطاء وإعادة استخدام")}
            </h1>
            <p className="text-sm text-[var(--text-muted)] font-arabic-body mt-1">
                {tr("كل ما هنا بسعر صفر مقصود وموسوم — لا دفع ولا رسوم، والاستلام بالاتفاق المباشر في مكان عام. إعادة بيع ما تستلمه بالعطاء ممنوعة.")}
            </p>
            <div className="flex flex-wrap gap-2 mt-4" role="tablist">
                {KINDS.map((k) => (
                    <button key={k || "all"} type="button" role="tab"
                        aria-selected={kind === k}
                        data-testid={`free-kind-${k || "all"}`}
                        onClick={() => setKind(k)}
                        className={`min-h-12 px-4 rounded-full font-arabic font-bold text-sm border ${kind === k ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}>
                        {k ? `${tr(GIVEAWAY_KIND_LABELS[k])} (${facets[k] || 0})` : tr("الكل")}
                    </button>
                ))}
                <CityPicker country={cc} value={city} testId="free-city-filter"
                    className="w-52 max-w-full"
                    onChange={(name) => setCity(name)} />
                <Link to="/post" className="min-h-12 inline-flex items-center px-4 rounded-full bg-[var(--success)] text-[var(--on-success)] font-arabic font-bold text-sm">
                    {tr("اعرض شيئًا مجانًا")}
                </Link>
            </div>
            {loading ? <p className="mt-8 font-arabic-body text-[var(--text-muted)]">{tr("جاري التحميل...")}</p>
                : items.length === 0
                    ? <p className="mt-8 font-arabic-body text-[var(--text-muted)]" data-testid="free-empty">{city ? tr("لا توجد نتائج") : tr("لا عطاءات متاحة حاليًا في دولتك")}</p>
                    : (
                        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 mt-5">
                            {items.map((item) => (
                                <div key={item.id}>
                                    <ListingCard listing={item} />
                                    {item.giveaway_block && (
                                        <button type="button"
                                            data-testid={`claim-${item.id}`}
                                            onClick={() => user ? setPledgeFor(item.id)
                                                : navigate(`/login?returnTo=${encodeURIComponent("/free")}`)}
                                            className="mt-1 w-full min-h-12 rounded-2xl bg-[var(--success)] text-[var(--on-success)] font-arabic font-bold text-sm">
                                            {tr("اطلب هذا العطاء")}
                                        </button>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
            {user && (
                <section className="mt-8" data-testid="my-giveaway-claims">
                    <h2 className="text-lg font-arabic font-black text-[var(--text)]">
                        {tr("طلبات العطاء")}
                    </h2>
                    {claims.length === 0
                        ? <p className="mt-2 text-sm font-arabic-body text-[var(--text-muted)]">{tr("لا طلبات عطاء بعد")}</p>
                        : claims.map((c) => (
                            <div key={c.id} data-testid={`claim-row-${c.id}`}
                                className="mt-2 flex flex-wrap items-center gap-2 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-3">
                                <span className="font-arabic-body text-sm text-[var(--text)]">
                                    {c.listing_title} · {c.role === "giver" ? tr("أنت المعطي") : tr("أنت المستلم")} · {tr(CLAIM_STATUS_LABELS[c.status] || c.status)}
                                </span>
                                {c.status === "pending" && c.role === "giver" && (
                                    <>
                                        <button type="button" disabled={busy}
                                            data-testid={`claim-accept-${c.id}`}
                                            onClick={() => decide(c, "accept")}
                                            className="min-h-12 px-4 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm disabled:opacity-50">{tr("قبول")}</button>
                                        <button type="button" disabled={busy}
                                            data-testid={`claim-decline-${c.id}`}
                                            onClick={() => decide(c, "decline")}
                                            className="min-h-12 px-4 rounded-full border border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)] disabled:opacity-50">{tr("رفض")}</button>
                                    </>
                                )}
                                {c.status === "pending" && c.role === "claimer" && (
                                    <button type="button" disabled={busy}
                                        data-testid={`claim-cancel-${c.id}`}
                                        onClick={() => decide(c, "cancel")}
                                        className="min-h-12 px-4 rounded-full border border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)] disabled:opacity-50">{tr("إلغاء")}</button>
                                )}
                            </div>
                        ))}
                </section>
            )}
            {points?.points?.length > 0 && (
                <section className="mt-8 bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-4" data-testid="meeting-points">
                    <h2 className="font-arabic font-black text-[var(--text)]">
                        {tr("أنواع أماكن لقاء عامة مقترحة")}
                    </h2>
                    <ul className="mt-2 space-y-1">
                        {points.points.map((p) => (
                            <li key={p.code} className="text-sm font-arabic-body text-[var(--text)]">
                                <span className="font-bold">{p.label_ar}</span> — {p.tip_ar}
                            </li>
                        ))}
                    </ul>
                    {points.disclaimer_ar && (
                        <p role="note" className="mt-3 text-xs leading-5 font-arabic-body font-bold text-[var(--warning)]">
                            {points.disclaimer_ar}
                        </p>
                    )}
                </section>
            )}
            {pledgeFor && (
                <PledgeDialog pledge={pledge} setPledge={setPledge} busy={busy}
                    onConfirm={claim} onClose={() => setPledgeFor(null)} />
            )}
        </main>
    );
}

function PledgeDialog({ pledge, setPledge, busy, onConfirm, onClose }) {
    const trapRef = useFocusTrap(onClose);
    return (
        <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-[var(--overlay)] p-4">
            <div ref={trapRef} role="dialog" aria-modal="true" aria-label={tr("طلب عطاء")}
                className="shaary-sheet-enter bg-[var(--surface)] rounded-t-3xl sm:rounded-3xl p-5 max-w-md w-full">
                <h2 className="font-arabic font-black text-[var(--text)]">{tr("طلب عطاء")}</h2>
                <label className="flex gap-2 mt-3 text-sm font-arabic-body text-[var(--text)]">
                    <input type="checkbox" checked={pledge}
                        onChange={(e) => setPledge(e.target.checked)}
                        className="w-5 h-5 shrink-0" />
                    {tr("أتعهد أن أستخدم ما أستلمه بنفسي وألا أعيد بيعه")}
                </label>
                <div className="flex gap-2 mt-4">
                    <button type="button" disabled={!pledge || busy} onClick={onConfirm}
                        data-testid="claim-confirm"
                        className="flex-1 min-h-12 rounded-2xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-black disabled:opacity-50">
                        {tr("إرسال الطلب")}
                    </button>
                    <button type="button" onClick={onClose}
                        className="flex-1 min-h-12 rounded-2xl border border-[var(--border)] font-arabic font-bold text-[var(--text)]">
                        {tr("إلغاء")}
                    </button>
                </div>
            </div>
        </div>
    );
}
