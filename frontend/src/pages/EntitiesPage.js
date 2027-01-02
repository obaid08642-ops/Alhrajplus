import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useCountry } from "@/contexts/CountryContext";
import { tr } from "@/contexts/I18nContext";
import ListingCard from "@/components/listings/ListingCard";
import CityPicker from "@/components/CityPicker";
import { ENTITY_KIND_LABELS } from "@/lib/freeGrowth";
import { fill } from "@/lib/earnedCoins";
import { resolvePageCountry } from "@/lib/countryCode";
import { PageSEO } from "@/components/SEO";
import { Skeleton } from "@/components/ui";

// S32b (U-082): free showroom/agency/store entities. No
// subscription, no fee, no coins — creation, members and the
// entity page are free for everyone in the country.
const KINDS = ["showroom", "agency", "store"];

function EntityCard({ entity }) {
    return (
        <Link to={`/entity/${encodeURIComponent(entity.slug || entity.id)}`}
            data-testid={`entity-card-${entity.id}`}
            className="block bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-4 hover:border-[var(--primary)]">
            <span className="text-[12px] font-arabic font-bold rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] px-2 py-0.5 text-[var(--text)]">
                {tr(ENTITY_KIND_LABELS[entity.kind] || entity.kind)} · {tr("مجاني")}
            </span>
            <h3 className="font-arabic font-extrabold text-[var(--text)] mt-2 break-words">{entity.name}</h3>
            {entity.city && <p className="text-xs text-[var(--text-muted)] font-arabic-body">{entity.city}</p>}
            <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1">
                {fill(tr("{members} عضو · {listings} إعلان"),
                    { members: entity.member_count || 0, listings: entity.listing_count || 0 })}
            </p>
        </Link>
    );
}

export function EntitiesPage() {
    const { user } = useAuth();
    const { country } = useCountry();
    const navigate = useNavigate();
    const cc = resolvePageCountry(country);
    const [items, setItems] = useState([]);
    const [mine, setMine] = useState({ owned: [], joined: [] });
    const [joinedTotal, setJoinedTotal] = useState(0);
    const [joinedBusy, setJoinedBusy] = useState(false);
    const [form, setForm] = useState({ kind: "showroom", name: "", city: "", description: "" });
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [query, setQuery] = useState("");
    const [appliedQuery, setAppliedQuery] = useState("");
    const [kindFilter, setKindFilter] = useState("");
    const [sort, setSort] = useState("newest");
    const [total, setTotal] = useState(0);
    const [loadingMore, setLoadingMore] = useState(false);
    const [respondBusy, setRespondBusy] = useState("");

    const loadSeq = useRef(0);
    const load = useCallback(async () => {
        const seq = ++loadSeq.current;
        if (!cc) { setLoading(true); return; }
        setLoading(true); setLoadError(false);
        try {
            const params = { country_code: cc, limit: 24, offset: 0, sort };
            if (appliedQuery) params.q = appliedQuery;
            if (kindFilter) params.kind = kindFilter;
            const { data } = await api.get("/seller-entities", { params });
            if (seq !== loadSeq.current) return;
            const rows = Array.isArray(data?.items) ? data.items : [];
            setItems(rows);
            setTotal(Number.isFinite(data?.total) ? data.total : rows.length);
        } catch (_) {
            if (seq !== loadSeq.current) return;
            setItems([]); setTotal(0); setLoadError(true);
        } finally { if (seq === loadSeq.current) setLoading(false); }
        if (user) {
            try {
                const { data } = await api.get("/seller-entities/mine", { params: { country_code: cc } });
                if (seq !== loadSeq.current) return;
                setMine({ owned: data?.owned || [], joined: data?.joined || [] });
                setJoinedTotal(Number.isFinite(data?.joined_total)
                    ? data.joined_total : (data?.joined || []).length);
            } catch (_) { /* directory still renders */ }
        } else if (seq === loadSeq.current) {
            setMine({ owned: [], joined: [] }); setJoinedTotal(0);
        }
    }, [cc, user, appliedQuery, kindFilter, sort]);
    useEffect(() => { load(); }, [load]);
    const loadMoreJoined = async () => {
        if (joinedBusy || mine.joined.length >= joinedTotal) return;
        setJoinedBusy(true);
        try {
            const { data } = await api.get("/seller-entities/mine", {
                params: { country_code: cc, joined_limit: 50,
                    joined_offset: mine.joined.length } });
            const rows = Array.isArray(data?.joined) ? data.joined : [];
            setMine((prev) => ({ ...prev, joined: [...prev.joined,
                ...rows.filter((r) => !prev.joined
                    .some((x) => x.id === r.id))] }));
            if (Number.isFinite(data?.joined_total)) {
                setJoinedTotal(data.joined_total);
            }
        } catch (_) { /* button stays for retry */ }
        finally { setJoinedBusy(false); }
    };

    const loadMore = async () => {
        if (loadingMore || items.length >= total) return;
        const seq = loadSeq.current;
        setLoadingMore(true);
        try {
            const params = { country_code: cc, limit: 24,
                offset: items.length, sort };
            if (appliedQuery) params.q = appliedQuery;
            if (kindFilter) params.kind = kindFilter;
            const { data } = await api.get("/seller-entities", { params });
            if (seq !== loadSeq.current) return;
            const rows = Array.isArray(data?.items) ? data.items : [];
            setItems((prev) => [...prev,
                ...rows.filter((r) => !prev.some((x) => x.id === r.id))]);
            if (Number.isFinite(data?.total)) setTotal(data.total);
        } catch (_) {
            toast.error(tr("تعذر تحميل البيانات"));
        } finally { setLoadingMore(false); }
    };

    const create = async () => {
        if (busy || form.name.trim().length < 3) return;
        setBusy(true);
        try {
            const { data } = await api.post("/seller-entities",
                { ...form, country_code: cc });
            toast.success(tr("تم إنشاء الكيان مجانًا"));
            navigate(`/entity/${encodeURIComponent(data.slug || data.id)}`);
        } catch (e) {
            toast.error(e?.response?.data?.detail || tr("تعذر تنفيذ الإجراء"));
        } finally { setBusy(false); }
    };

    const respond = async (entity, action) => {
        if (respondBusy) return;
        setRespondBusy(entity.id);
        try {
            await api.post(`/seller-entities/${encodeURIComponent(entity.id)}/members/me/respond`,
                { action, country_code: cc });
            toast.success(tr("تم"));
            load();
        } catch (e) {
            toast.error(e?.response?.data?.detail || tr("تعذر تنفيذ الإجراء"));
        } finally { setRespondBusy(""); }
    };

    const inputCls = "w-full min-h-12 px-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] font-arabic-body text-sm";
    return (
        <div className="max-w-6xl mx-auto px-4 py-6" data-testid="entities-page">
            <PageSEO path="/entities"
                title={tr("المعارض والوكالات والمتاجر")}
                description={tr("معارض ووكالات ومتاجر مجانية في دولتك على شاري — أنشئ كيانك مجانًا دون اشتراك أو رسوم.")} />
            <h1 className="text-2xl font-arabic font-extrabold text-[var(--text)]">
                {tr("المعارض والوكالات — مجانًا")}
            </h1>
            <p className="text-sm text-[var(--text-muted)] font-arabic-body mt-1">
                {tr("صفحة كيان بأعضاء وإعلانات، بلا اشتراك وبلا أي رسوم.")}
            </p>
            {mine.joined.filter((e) => e.my_status === "invited").map((e) => (
                <div key={e.id} data-testid={`entity-invite-${e.id}`}
                    className="mt-3 flex flex-wrap items-center gap-2 bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-3">
                    <span className="font-arabic-body text-sm text-[var(--text)]">
                        {fill(tr("دعوة للانضمام إلى {name}"), { name: e.name })}
                    </span>
                    <button type="button" disabled={!!respondBusy} onClick={() => respond(e, "accept")}
                        className="min-h-12 px-4 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">{tr("قبول")}</button>
                    <button type="button" disabled={!!respondBusy} onClick={() => respond(e, "decline")}
                        className="min-h-12 px-4 rounded-full border border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">{tr("رفض")}</button>
                </div>
            ))}
            <section className="mt-5 bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-4">
                <h2 className="font-arabic font-extrabold text-[var(--text)]">{tr("أنشئ كيانك مجانًا")}</h2>
                <div className="grid sm:grid-cols-2 gap-2 mt-3">
                    <select value={form.kind} aria-label={tr("نوع الكيان")}
                        onChange={(e) => setForm({ ...form, kind: e.target.value })} className={inputCls}>
                        {KINDS.map((k) => <option key={k} value={k}>{tr(ENTITY_KIND_LABELS[k])}</option>)}
                    </select>
                    <input id="entity-create-name" value={form.name} maxLength={100} placeholder={tr("اسم المعرض أو الوكالة")}
                        aria-label={tr("اسم المعرض أو الوكالة")}
                        onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputCls} />
                    <CityPicker country={cc} value={form.city} testId="entity-create-city"
                        onChange={(city) => setForm((f) => ({ ...f, city }))} />
                    <input value={form.description} maxLength={1000} placeholder={tr("وصف قصير")}
                        aria-label={tr("وصف قصير")}
                        onChange={(e) => setForm({ ...form, description: e.target.value })} className={inputCls} />
                </div>
                <button type="button" disabled={busy || (!!user && form.name.trim().length < 3)} onClick={() => user ? create()
                    : navigate(`/login?returnTo=${encodeURIComponent("/entities")}`)}
                    data-testid="entity-create"
                    className="mt-3 min-h-12 px-6 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-extrabold disabled:opacity-50">
                    {tr("إنشاء الكيان")}
                </button>
            </section>
            {mine.owned.length > 0 && (
                <>
                    <h2 className="font-arabic font-extrabold text-[var(--text)] mt-6">{tr("كياناتي")}</h2>
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-2">
                        {mine.owned.map((e) => <EntityCard key={e.id} entity={e} />)}
                    </div>
                </>
            )}
            {mine.joined.some((e) => e.my_status === "active") && (
                <>
                    <h2 className="font-arabic font-extrabold text-[var(--text)] mt-6">{tr("كيانات انضممت إليها")}</h2>
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-2">
                        {mine.joined.filter((e) => e.my_status === "active")
                            .map((e) => <EntityCard key={e.id} entity={e} />)}
                    </div>
                </>
            )}
            {mine.joined.length < joinedTotal && (
                <button type="button" data-testid="entities-joined-more"
                    disabled={joinedBusy} onClick={loadMoreJoined}
                    className="mt-3 min-h-12 px-5 rounded-2xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-extrabold text-sm">
                    {joinedBusy ? tr("جاري التحميل...")
                        : `${tr("عرض المزيد")} (${mine.joined.length} / ${joinedTotal})`}
                </button>
            )}
            <h2 className="font-arabic font-extrabold text-[var(--text)] mt-6">{tr("كل الكيانات في دولتك")}</h2>
            <form data-testid="entities-search" className="flex flex-wrap gap-2 mt-3"
                onSubmit={(e) => { e.preventDefault();
                    setAppliedQuery(query.trim().slice(0, 80)); }}>
                <input value={query} maxLength={80}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={tr("ابحث باسم الكيان")}
                    aria-label={tr("ابحث باسم الكيان")}
                    data-testid="entities-search-input"
                    className="flex-1 min-w-[180px] min-h-12 px-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] font-arabic-body text-sm" />
                <select value={kindFilter} aria-label={tr("نوع الكيان")}
                    data-testid="entities-kind-filter"
                    onChange={(e) => setKindFilter(e.target.value)}
                    className="min-h-12 px-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] font-arabic-body text-sm">
                    <option value="">{tr("كل الأنواع")}</option>
                    {KINDS.map((k) => <option key={k} value={k}>{tr(ENTITY_KIND_LABELS[k])}</option>)}
                </select>
                <select value={sort} aria-label={tr("ترتيب النتائج")}
                    data-testid="entities-sort"
                    onChange={(e) => setSort(e.target.value)}
                    className="min-h-12 px-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] font-arabic-body text-sm">
                    <option value="newest">{tr("الأحدث")}</option>
                    <option value="oldest">{tr("الأقدم")}</option>
                    <option value="name">{tr("بالاسم")}</option>
                    <option value="listings">{tr("الأكثر إعلانات")}</option>
                </select>
                <button type="submit" data-testid="entities-search-submit"
                    className="min-h-12 px-5 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">
                    {tr("بحث")}
                </button>
                {(appliedQuery || kindFilter) && (
                    <button type="button" data-testid="entities-search-clear"
                        onClick={() => { setQuery(""); setAppliedQuery("");
                            setKindFilter(""); }}
                        className="min-h-12 px-5 rounded-full border border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">
                        {tr("مسح البحث")}
                    </button>
                )}
            </form>
            {loading
                ? <p className="mt-3 font-arabic-body text-[var(--text-muted)]" data-testid="entities-loading">{tr("جاري التحميل...")}</p>
                : loadError
                ? <div className="mt-3 space-y-2" role="alert" data-testid="entities-error">
                    <p className="font-arabic-body text-[var(--danger)]">{tr("تعذر تحميل البيانات")}</p>
                    <button type="button" onClick={load} data-testid="entities-retry"
                        className="min-h-12 px-5 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">{tr("إعادة المحاولة")}</button>
                </div>
                : items.length === 0
                ? <div className="mt-3 space-y-2" data-testid="entities-empty">
                    <p className="font-arabic-body text-[var(--text-muted)]">{(appliedQuery || kindFilter) ? tr("لا نتائج مطابقة") : tr("لا كيانات بعد في دولتك")}</p>
                    <button type="button" data-testid="entities-empty-cta"
                        onClick={() => document.getElementById("entity-create-name")?.focus()}
                        className="min-h-12 px-5 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">{tr("أنشئ كيانك مجانًا")}</button>
                </div>
                : <>
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-2">
                        {items.map((e) => <EntityCard key={e.id} entity={e} />)}
                    </div>
                    {items.length < total && (
                        <div className="mt-4 text-center">
                            <button type="button" data-testid="entities-more"
                                onClick={loadMore} disabled={loadingMore}
                                className="min-h-12 px-6 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm disabled:opacity-50">
                                {loadingMore ? tr("جاري التحميل...") : tr("عرض المزيد")}
                            </button>
                            <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1 tabular-nums">
                                {items.length} / {total}
                            </p>
                        </div>
                    )}
                </>}
        </div>
    );
}

export function EntityPage() {
    const { entityId } = useParams();
    const { user } = useAuth();
    const { country } = useCountry();
    const cc = resolvePageCountry(country);
    const [entity, setEntity] = useState(null);
    const [error, setError] = useState(false);
    const [inviteId, setInviteId] = useState("");
    const [myListings, setMyListings] = useState([]);
    const [edit, setEdit] = useState(null);
    const [audit, setAudit] = useState(null);
    const [auditTotal, setAuditTotal] = useState(0);
    const [extraListings, setExtraListings] = useState([]);
    const [listingsBusy, setListingsBusy] = useState(false);
    const [actBusy, setActBusy] = useState(false);
    const [attachQuery, setAttachQuery] = useState("");
    const [attachShown, setAttachShown] = useState(20);
    useEffect(() => {
        setEdit(null); setAudit(null); setExtraListings([]);
        setInviteId(""); setAttachQuery(""); setAttachShown(20);
    }, [entityId, cc]);

    const load = useCallback(async () => {
        try {
            const { data } = await api.get(
                `/seller-entities/${encodeURIComponent(entityId)}`,
                { params: { country_code: cc } });
            setEntity(data);
        } catch (_) { setError(true); }
    }, [entityId, cc]);
    useEffect(() => { load(); }, [load]);
    useEffect(() => {
        if (!user) return;
        api.get("/listings/me/mine",
            { params: { country_code: cc, limit: 100, offset: 0 } })
            .then(({ data }) => setMyListings(
                Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : []))
            .catch(() => setMyListings([]));
    }, [user, cc]);

    if (error) return (
        <div className="max-w-4xl mx-auto px-4 py-10 font-arabic-body text-[var(--text)] text-center space-y-3" data-testid="entity-not-found">
            <p>{tr("الكيان غير موجود في دولتك")}</p>
            <div className="flex flex-wrap justify-center gap-2">
                <button type="button" data-testid="entity-retry"
                    onClick={() => { setError(false); load(); }}
                    className="min-h-12 px-5 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">{tr("إعادة المحاولة")}</button>
                <Link to="/entities" data-testid="entity-not-found-cta"
                    className="min-h-12 inline-flex items-center px-5 rounded-full border border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">{tr("كل الكيانات في دولتك")}</Link>
            </div>
        </div>
    );
    if (!entity) return <div className="max-w-6xl mx-auto px-3 sm:px-6 py-6" role="status" aria-label={tr("جاري التحميل...")} data-testid="entity-skeleton"><Skeleton variant="list" lines={5} /></div>;

    const isMember = user && (entity.members || []).some((m) => m.user_id === user.id);
    const isOwner = user && entity.owner_id === user.id;
    const myRole = user
        ? (entity.members || []).find((m) => m.user_id === user.id)?.role
        : null;
    const canEdit = myRole === "owner" || myRole === "manager";
    const editForm = edit || {
        name: entity.name || "", city: entity.city || "",
        description: entity.description || "",
    };
    const loadAudit = async () => {
        if (audit) { setAudit(null); return; }
        try {
            const { data } = await api.get(
                `/seller-entities/${encodeURIComponent(entity.id)}/audit`,
                { params: { country_code: cc, limit: 50, offset: 0 } });
            const rows = Array.isArray(data?.items) ? data.items : [];
            setAudit(rows);
            setAuditTotal(Number.isFinite(data?.total) ? data.total : rows.length);
        } catch (e) {
            toast.error(e?.response?.data?.detail || tr("تعذر تنفيذ الإجراء"));
        }
    };
    const loadMoreAudit = async () => {
        if (!audit || audit.length >= auditTotal) return;
        try {
            const { data } = await api.get(
                `/seller-entities/${encodeURIComponent(entity.id)}/audit`,
                { params: { country_code: cc, limit: 50,
                    offset: audit.length } });
            const rows = Array.isArray(data?.items) ? data.items : [];
            setAudit((prev) => [...prev,
                ...rows.filter((r) => !prev.some((x) => x.id === r.id))]);
            if (Number.isFinite(data?.total)) setAuditTotal(data.total);
        } catch (e) {
            toast.error(e?.response?.data?.detail || tr("تعذر تنفيذ الإجراء"));
        }
    };
    const allListings = [...(entity.listings || []),
        ...extraListings.filter((l) => !(entity.listings || [])
            .some((x) => x.id === l.id))];
    const listingsTotal = Number.isFinite(entity.listings_total)
        ? entity.listings_total : (entity.listing_count || allListings.length);
    const loadMoreListings = async () => {
        if (listingsBusy || allListings.length >= listingsTotal) return;
        setListingsBusy(true);
        try {
            const { data } = await api.get(
                `/seller-entities/${encodeURIComponent(entity.id)}`,
                { params: { country_code: cc, listings_limit: 20,
                    listings_offset: allListings.length } });
            const rows = Array.isArray(data?.listings) ? data.listings : [];
            setExtraListings((prev) => [...prev,
                ...rows.filter((r) => !allListings.some((x) => x.id === r.id))]);
        } catch (e) {
            toast.error(e?.response?.data?.detail || tr("تعذر تنفيذ الإجراء"));
        } finally { setListingsBusy(false); }
    };
    const act = async (fn, okMsg) => {
        if (actBusy) return;
        setActBusy(true);
        try { await fn(); toast.success(okMsg); setExtraListings([]); load(); }
        catch (e) { toast.error(e?.response?.data?.detail || tr("تعذر تنفيذ الإجراء")); }
        finally { setActBusy(false); }
    };

    return (
        <div className="max-w-6xl mx-auto px-4 py-6" data-testid="entity-page">
            <PageSEO path={`/entity/${encodeURIComponent(entity.slug || entity.id)}`}
                title={entity.name}
                description={entity.description || tr("معرض أو وكالة أو متجر مجاني على شاري.")} />
            <span className="text-[12px] font-arabic font-bold rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] px-2 py-0.5 text-[var(--text)]">
                {tr(ENTITY_KIND_LABELS[entity.kind] || entity.kind)} · {tr("مجاني بلا اشتراك")}
            </span>
            <h1 className="text-2xl font-arabic font-extrabold text-[var(--text)] mt-2">{entity.name}</h1>
            {entity.city && <p className="text-sm text-[var(--text-muted)] font-arabic-body">{entity.city}</p>}
            {entity.description && <p className="text-sm text-[var(--text)] font-arabic-body mt-2">{entity.description}</p>}
            {canEdit && (
                <section className="mt-4 bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-4" data-testid="entity-edit">
                    <h2 className="font-arabic font-extrabold text-[var(--text)]">{tr("تعديل الكيان")}</h2>
                    <div className="grid sm:grid-cols-2 gap-2 mt-3">
                        <input value={editForm.name} maxLength={100}
                            aria-label={tr("اسم المعرض أو الوكالة")}
                            onChange={(e) => setEdit({ ...editForm, name: e.target.value })}
                            className="w-full min-h-12 px-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] font-arabic-body text-sm" />
                        <CityPicker country={cc} value={editForm.city} testId="entity-edit-city"
                            onChange={(city) => setEdit({ ...editForm, city })} />
                        <input value={editForm.description} maxLength={1000}
                            aria-label={tr("وصف قصير")} placeholder={tr("وصف قصير")}
                            onChange={(e) => setEdit({ ...editForm, description: e.target.value })}
                            className="w-full min-h-12 px-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] font-arabic-body text-sm" />
                    </div>
                    <div className="flex flex-wrap gap-2 mt-3">
                        <button type="button" data-testid="entity-save"
                            onClick={() => act(() => api.patch(
                                `/seller-entities/${encodeURIComponent(entity.id)}`,
                                { ...editForm, country_code: cc }), tr("تم"))}
                            className="min-h-12 px-5 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">
                            {tr("حفظ")}
                        </button>
                        {isOwner && (
                            <button type="button" data-testid="entity-status"
                                onClick={() => act(() => api.patch(
                                    `/seller-entities/${encodeURIComponent(entity.id)}`,
                                    { status: entity.status === "paused" ? "active" : "paused", country_code: cc }), tr("تم"))}
                                className="min-h-12 px-5 rounded-full border border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">
                                {entity.status === "paused" ? tr("استئناف الكيان") : tr("إيقاف الكيان مؤقتًا")}
                            </button>
                        )}
                        <button type="button" data-testid="entity-audit"
                            onClick={loadAudit}
                            className="min-h-12 px-5 rounded-full border border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">
                            {tr("عرض سجل التدقيق")}
                        </button>
                    </div>
                    {audit && (
                        <div data-testid="entity-audit-list">
                            <h3 className="font-arabic font-extrabold text-[var(--text)] mt-4">{tr("سجل التدقيق")}</h3>
                            {audit.length === 0 && (
                                <p className="mt-2 text-sm font-arabic-body text-[var(--text-muted)]" data-testid="entity-audit-empty">{tr("لا توجد بيانات بعد")}</p>
                            )}
                            <ul className="mt-2 space-y-1">
                                {audit.map((a) => (
                                    <li key={a.id} className="text-xs font-arabic-body text-[var(--text-muted)]">
                                        {a.action} · {a.created_at ? new Date(a.created_at).toLocaleString() : ""}
                                    </li>
                                ))}
                            </ul>
                            {audit.length < auditTotal && (
                                <button type="button" data-testid="entity-audit-more"
                                    onClick={loadMoreAudit}
                                    className="mt-2 min-h-12 px-5 rounded-full border border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">
                                    {tr("عرض المزيد")} ({audit.length} / {auditTotal})
                                </button>
                            )}
                        </div>
                    )}
                </section>
            )}
            <h2 className="font-arabic font-extrabold text-[var(--text)] mt-5">
                {fill(tr("الأعضاء ({n})"), { n: entity.member_count || 0 })}
            </h2>
            <ul className="mt-2 space-y-1">
                {(entity.members || []).map((m) => (
                    <li key={m.user_id} className="flex items-center gap-2 text-sm font-arabic-body text-[var(--text)]">
                        <Link to={`/seller/${encodeURIComponent(m.user_id)}`} className="font-bold hover:underline">
                            {m.name || tr("عضو")}
                        </Link>
                        <span className="text-[var(--text-muted)]">
                            {m.role === "owner" ? tr("المالك") : m.role === "manager" ? tr("مشرف") : tr("عضو")}
                        </span>
                        {isOwner && m.role !== "owner" && (
                            <button type="button" data-testid={`entity-remove-${m.user_id}`}
                                onClick={() => act(() => api.delete(
                                    `/seller-entities/${encodeURIComponent(entity.id)}/members/${encodeURIComponent(m.user_id)}`,
                                    { params: { country_code: cc } }), tr("تمت إزالة العضو"))}
                                className="min-h-12 px-3 text-[var(--danger)] font-arabic font-bold">
                                {tr("إزالة")}
                            </button>
                        )}
                    </li>
                ))}
            </ul>
            {(isOwner || isMember) && (
                <div className="mt-4 flex flex-wrap gap-2">
                    <input value={inviteId} onChange={(e) => setInviteId(e.target.value)}
                        placeholder={tr("معرّف المستخدم لدعوته")} aria-label={tr("معرّف المستخدم لدعوته")}
                        className="min-h-12 px-3 rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] font-arabic-body text-sm" />
                    <button type="button" data-testid="entity-invite"
                        disabled={actBusy || !inviteId.trim()}
                        onClick={() => act(() => api.post(
                            `/seller-entities/${encodeURIComponent(entity.id)}/members`,
                            { user_id: inviteId.trim(), role: "member", country_code: cc }),
                            tr("تم إرسال الدعوة"))}
                        className="min-h-12 px-4 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">
                        {tr("دعوة عضو")}
                    </button>
                </div>
            )}
            {isMember && myListings.length > 0 && (
                <>
                    <h2 className="font-arabic font-extrabold text-[var(--text)] mt-6">{tr("اربط إعلانك بهذا الكيان")}</h2>
                    <input value={attachQuery}
                        onChange={(e) => { setAttachQuery(e.target.value);
                            setAttachShown(20); }}
                        placeholder={tr("بحث")} aria-label={tr("بحث")}
                        data-testid="entity-attach-search"
                        className="mt-2 w-full min-h-12 px-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] font-arabic-body text-sm" />
                    <div className="flex flex-wrap gap-2 mt-2">
                        {myListings
                            .filter((l) => !allListings.some((x) => x.id === l.id))
                            .filter((l) => !attachQuery.trim() ||
                                String(l.title || "").includes(attachQuery.trim()))
                            .slice(0, attachShown).map((l) => (
                            <button key={l.id} type="button" data-testid={`entity-attach-${l.id}`}
                                onClick={() => act(() => api.post(
                                    `/seller-entities/${encodeURIComponent(entity.id)}/listings/${encodeURIComponent(l.id)}`,
                                    null, { params: { country_code: cc } }), tr("تم ربط الإعلان"))}
                                className="min-h-12 px-3 rounded-full border border-[var(--border)] bg-[var(--surface)] font-arabic-body text-sm text-[var(--text)]">
                                {l.title}
                            </button>
                        ))}
                    </div>
                    {myListings.filter((l) => !allListings
                        .some((x) => x.id === l.id))
                        .filter((l) => !attachQuery.trim() ||
                            String(l.title || "").includes(attachQuery.trim()))
                        .length > attachShown && (
                        <button type="button" data-testid="entity-attach-more"
                            onClick={() => setAttachShown((n) => n + 20)}
                            className="mt-2 min-h-12 px-5 rounded-full border border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">
                            {tr("عرض المزيد")}
                        </button>
                    )}
                </>
            )}
            <h2 className="font-arabic font-extrabold text-[var(--text)] mt-6">
                {fill(tr("إعلانات الكيان ({n})"), { n: entity.listing_count || 0 })}
            </h2>
            {allListings.length === 0
                ? <p className="mt-2 font-arabic-body text-[var(--text-muted)]">{tr("لا إعلانات مرتبطة بعد")}</p>
                : <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 mt-2">
                    {allListings.map((l) => (
                        <div key={l.id}>
                            <ListingCard listing={l} />
                            {(canEdit || (user && l.user_id === user.id)) && (
                                <button type="button" data-testid={`entity-detach-${l.id}`}
                                    onClick={() => act(() => api.delete(
                                        `/seller-entities/${encodeURIComponent(entity.id)}/listings/${encodeURIComponent(l.id)}`,
                                        { params: { country_code: cc } }), tr("تم"))}
                                    className="mt-1 w-full min-h-12 rounded-2xl border border-[var(--border)] font-arabic font-bold text-sm text-[var(--text)]">
                                    {tr("فصل الإعلان عن الكيان")}
                                </button>
                            )}
                        </div>
                    ))}
                </div>}
            {allListings.length < listingsTotal && (
                <div className="mt-4 text-center">
                    <button type="button" data-testid="entity-listings-more"
                        onClick={loadMoreListings} disabled={listingsBusy}
                        className="min-h-12 px-6 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm disabled:opacity-50">
                        {listingsBusy ? tr("جاري التحميل...") : tr("عرض المزيد")}
                    </button>
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-1 tabular-nums">
                        {allListings.length} / {listingsTotal}
                    </p>
                </div>
            )}
        </div>
    );
}
