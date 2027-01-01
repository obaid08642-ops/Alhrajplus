// LocationsPanel — Phase 2 (2C-web) admin tree over the canonical
// locations collection: browse by country/level, global search, the
// needs_parent repair queue, create / rename / move / deactivate via
// /api/locations/admin/*. Edits are admin_edited server-side, so seed
// re-import never overwrites them; deactivation is soft (listings may
// reference the id).
import { useCallback, useEffect, useRef, useState } from "react";
import api from "@/lib/api";
import { tr, useI18n } from "@/contexts/I18nContext";
import { toast } from "sonner";
import { Icon } from "../../components/ui";
import { confirmDialog, promptDialog } from "@/lib/appDialog";
import AdminLoadError from "@/components/admin/AdminLoadError";

const COUNTRIES = ["SA", "AE", "KW", "QA", "BH", "OM", "EG"];
const LEVELS = ["adm1", "adm2", "adm3", "city"];

function levelLabel(level) {
    const labels = {
        adm1: tr("منطقة / محافظة"),
        adm2: tr("مدينة"),
        adm3: tr("حي"),
        city: tr("قرية / منطقة"),
    };
    return Object.prototype.hasOwnProperty.call(labels, level) ? labels[level] : safeText(level, 32);
}

// Malformed-payload guards: node/overview rows are not trusted shapes.
const isRecord = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const safeText = (v, cap) => { const t = typeof v === "string" ? v : (typeof v === "number" && Number.isFinite(v) ? String(v) : ""); return t.slice(0, cap); };
const safeId = (v) => safeText(v, 128).trim();
const clampCount = (v) => { const n = typeof v === "string" && v.trim() ? Number(v) : v; return typeof n === "number" && Number.isFinite(n) ? Math.min(1000000000, Math.max(0, Math.floor(n))) : 0; };
const errText = (e, fb) => { const d = e?.response?.data?.detail; return typeof d === "string" && d.trim() ? d.slice(0, 300) : fb; };
const safeNames = (v) => Array.isArray(v) ? v.map((x) => safeText(x, 120)).filter(Boolean).slice(0, 10) : [];
const normNode = (raw) => {
    if (!isRecord(raw)) return null;
    const id = safeId(raw.id); if (!id) return null;
    return { ...raw, id, level: LEVELS.includes(raw.level) ? raw.level : safeText(raw.level, 32),
        parent_id: safeId(raw.parent_id) || null,
        name_ar: safeText(raw.name_ar, 120), name_en: safeText(raw.name_en, 120),
        name_short_ar: safeText(raw.name_short_ar, 120),
        path_names_ar: safeNames(raw.path_names_ar), path_names_en: safeNames(raw.path_names_en),
        aliases: Array.isArray(raw.aliases) ? raw.aliases.map((a) => safeText(a, 80)).filter(Boolean).slice(0, 20) : [],
        children_count: clampCount(raw.children_count),
        needs_parent: Boolean(raw.needs_parent), active: raw.active !== false,
        lat: typeof raw.lat === "number" && Number.isFinite(raw.lat) ? raw.lat : "",
        lng: typeof raw.lng === "number" && Number.isFinite(raw.lng) ? raw.lng : "" };
};
const normNodes = (list, cap) => { if (!Array.isArray(list)) return []; const seen = new Set(), out = []; for (const r of list) { if (out.length >= cap) break; const n = normNode(r); if (!n || seen.has(n.id)) continue; seen.add(n.id); out.push(n); } return out; };
const normOverview = (data) => {
    if (!isRecord(data)) return null;
    const out = {};
    for (const cc of COUNTRIES) {
        const r = data[cc]; if (!isRecord(r)) continue;
        const levels = {}; for (const lv of LEVELS) levels[lv] = clampCount(isRecord(r.levels) ? r.levels[lv] : 0);
        out[cc] = { total: clampCount(r.total), inactive: clampCount(r.inactive), needs_parent: clampCount(r.needs_parent), levels };
    }
    return out;
};

const inputCls = "bg-[var(--surface-elevated)] rounded-xl px-3 py-2 min-h-[48px] text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body w-full";
const btnCls = "bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-4 py-2 min-h-[48px] inline-flex items-center justify-center gap-1 text-sm font-arabic font-bold disabled:opacity-50";
const ghostCls = "rounded-full px-3 py-1.5 min-h-[48px] inline-flex items-center justify-center text-xs font-arabic font-bold border border-[var(--border)] text-[var(--text)] disabled:opacity-50";

export default function LocationsPanel({ country: adminCountry }) {
    const { lang } = useI18n();
    const [overview, setOverview] = useState(null);
    const [country, setCountry] = useState(
        COUNTRIES.includes(adminCountry) ? adminCountry : "SA");
    const [stack, setStack] = useState([]); // breadcrumb nodes drilled into
    const [rows, setRows] = useState([]);
    const [total, setTotal] = useState(0);
    const [q, setQ] = useState("");
    const [level, setLevel] = useState("");
    const [needsParentOnly, setNeedsParentOnly] = useState(false);
    const [includeInactive, setIncludeInactive] = useState(true);
    const [loading, setLoading] = useState(false);
    const [selected, setSelected] = useState(null);
    const [nodeDetail, setNodeDetail] = useState(null);
    const [form, setForm] = useState(null); // edit/create draft
    const [parentQ, setParentQ] = useState("");
    const [parentHits, setParentHits] = useState([]);
    const [busy, setBusy] = useState(false);
    const [overviewError, setOverviewError] = useState("");
    const [loadError, setLoadError] = useState("");
    const guardRef = useRef(new Set());
    const seqRef = useRef({ load: 0, overview: 0, parents: 0 });
    const acquire = (key) => { if (guardRef.current.has(key)) return false; guardRef.current.add(key); return true; };
    const release = (key) => guardRef.current.delete(key);

    const parent = stack.length ? stack[stack.length - 1] : null;
    const searching = Boolean(q.trim() || level || needsParentOnly);

    const loadOverview = useCallback(async () => {
        const seq = ++seqRef.current.overview;
        setOverviewError("");
        try {
            const { data } = await api.get("/locations/admin/overview");
            if (seq === seqRef.current.overview) setOverview(normOverview(data));
        } catch (e) { if (seq === seqRef.current.overview) { setOverview(null); setOverviewError(errText(e, tr("تعذر تحميل البيانات"))); } }
    }, []);

    const load = useCallback(async () => {
        const seq = ++seqRef.current.load;
        setLoading(true); setLoadError("");
        try {
            const params = {
                country: COUNTRIES.includes(country) ? country : "SA", limit: 500, include_inactive: Boolean(includeInactive),
            };
            if (searching) {
                if (q.trim()) params.q = q.trim().slice(0, 100);
                if (LEVELS.includes(level)) params.level = level;
                if (needsParentOnly) params.needs_parent = true;
            } else if (parent) {
                params.parent_id = safeId(parent.id);
            }
            const { data } = await api.get("/locations/admin/nodes", { params });
            if (seq !== seqRef.current.load) return;
            setRows(normNodes(isRecord(data) ? data.items : null, 500));
            setTotal(clampCount(isRecord(data) ? data.total : 0));
        } catch (e) {
            if (seq !== seqRef.current.load) return;
            setRows([]); setTotal(0);
            setLoadError(errText(e, tr("تعذر تحميل المواقع")));
            toast.error(errText(e, tr("تعذر تحميل المواقع")));
        } finally { if (seq === seqRef.current.load) setLoading(false); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [country, parent?.id, q, level, needsParentOnly, includeInactive]);

    const pickCountry = useCallback((cc) => {
        if (!COUNTRIES.includes(cc)) return;
        setCountry(cc); setStack([]); setSelected(null); setForm(null);
        setQ(""); setLevel(""); setNeedsParentOnly(false);
    }, []);

    useEffect(() => { loadOverview(); }, [loadOverview]);
    useEffect(() => {
        if (COUNTRIES.includes(adminCountry)) pickCountry(adminCountry);
    }, [adminCountry, pickCountry]);
    useEffect(() => {
        const timer = setTimeout(load, q ? 300 : 0);
        return () => clearTimeout(timer);
    }, [load, q]);

    const startCreate = () => {
        setSelected(null);
        setForm({
            mode: "create", level: parent ? nextLevel(parent.level) : "adm1",
            parent_id: safeId(parent?.id) || null, parent_name: safeText(parent?.name_ar, 120),
            name_ar: "", name_en: "", aliases: "", lat: "", lng: "",
        });
        setParentQ(""); setParentHits([]);
    };

    const showDetail = async (raw) => {
        const node = normNode(raw); if (!node) return;
        setSelected(node); setNodeDetail(null);
        try {
            const { data } = await api.get(`/locations/get/${encodeURIComponent(node.id)}`,
                { params: { country_code: country, lang } });
            if (isRecord(data)) {
                setNodeDetail({
                    id: safeId(data.id) || node.id,
                    name_ar: safeText(data.name_ar, 120),
                    name_en: safeText(data.name_en, 120),
                    level: safeText(data.level, 32),
                    path_ids: (Array.isArray(data.path_ids) ? data.path_ids : [])
                        .map((x) => safeId(x)).filter(Boolean).slice(0, 10),
                });
            }
        } catch (e) { toast.error(errText(e, tr("تعذر تحميل البيانات"))); }
    };
    const startEdit = (raw) => {
        const node = normNode(raw); if (!node) return;
        setSelected(node);
        setForm({
            mode: "edit", id: node.id, level: node.level,
            parent_id: node.parent_id || null,
            parent_name: node.path_names_ar.slice(0, -1).join(" ← "),
            name_ar: node.name_ar, name_en: node.name_en,
            aliases: node.aliases.join(", "),
            lat: node.lat, lng: node.lng,
            active: node.active,
        });
        setParentQ(""); setParentHits([]);
    };

    const searchParents = async (rawText) => {
        const text = safeText(rawText, 100);
        setParentQ(text);
        const seq = ++seqRef.current.parents;
        if (text.trim().length < 2) { setParentHits([]); return; }
        try {
            const { data } = await api.get("/locations/admin/nodes", {
                params: { country: COUNTRIES.includes(country) ? country : "SA", q: text.trim(), limit: 20 },
            });
            if (seq !== seqRef.current.parents) return;
            setParentHits(normNodes(isRecord(data) ? data.items : null, 20).filter((n) => n.id !== form?.id));
        } catch (e) { if (seq === seqRef.current.parents) { setParentHits([]); toast.error(errText(e, tr("تعذر تحميل البيانات"))); } }
    };

    const submit = async () => {
        if (!isRecord(form) || !safeText(form.name_ar, 120).trim()) { toast.error(tr("الاسم بالعربية مطلوب")); return; }
        const lat = form.lat === "" || form.lat == null ? null : Number(form.lat);
        const lng = form.lng === "" || form.lng == null ? null : Number(form.lng);
        if ((lat !== null && (!Number.isFinite(lat) || lat < -90 || lat > 90)) ||
            (lng !== null && (!Number.isFinite(lng) || lng < -180 || lng > 180))) {
            toast.error(tr("تعذر حفظ الموقع")); return;
        }
        if (!acquire("submit")) return;
        setBusy(true);
        const aliases = safeText(form.aliases, 2000).split(",").map((a) => a.trim().slice(0, 80)).filter(Boolean).slice(0, 20);
        const nameAr = safeText(form.name_ar, 120).trim();
        const nameEn = safeText(form.name_en, 120).trim() || null;
        const parentId = safeId(form.parent_id) || null;
        try {
            if (form.mode === "create") {
                await api.post("/locations/admin/nodes", {
                    country: COUNTRIES.includes(country) ? country : "SA",
                    level: LEVELS.includes(form.level) ? form.level : "adm1",
                    parent_id: parentId,
                    name_ar: nameAr,
                    name_en: nameEn,
                    aliases, lat, lng,
                });
                toast.success(tr("تمت إضافة الموقع"));
            } else {
                const id = safeId(form.id); if (!id) { toast.error(tr("تعذر حفظ الموقع")); return; }
                await api.patch(`/locations/admin/nodes/${encodeURIComponent(id)}`, {
                    name_ar: nameAr,
                    name_en: nameEn,
                    aliases, lat, lng,
                    parent_id: parentId,
                    active: Boolean(form.active),
                });
                toast.success(tr("تم حفظ الموقع"));
            }
            setForm(null); setSelected(null);
            await Promise.all([load(), loadOverview()]);
        } catch (e) {
            toast.error(errText(e, tr("تعذر حفظ الموقع")));
        } finally { setBusy(false); release("submit"); }
    };

    const toggleActive = async (raw) => {
        const node = normNode(raw); if (!node) return;
        if (!acquire(`toggle-${node.id}`)) return;
        setBusy(true);
        try {
            if (node.active === false) {
                await api.patch(`/locations/admin/nodes/${encodeURIComponent(node.id)}`, { active: true });
            } else {
                if (!await confirmDialog(`${tr("تعطيل الموقع:")} ${node.name_ar}؟`)) return;
                await api.delete(`/locations/admin/nodes/${encodeURIComponent(node.id)}`);
            }
            setForm(null); setSelected(null);
            await Promise.all([load(), loadOverview()]);
        } catch (e) {
            toast.error(errText(e, tr("تعذر حفظ الموقع")));
        } finally { setBusy(false); release(`toggle-${node.id}`); }
    };

    const nodeName = (node) => (lang === "ar"
        ? safeText(node?.name_short_ar, 120) || safeText(node?.name_ar, 120)
        : safeText(node?.name_en, 120) || safeText(node?.name_ar, 120));

    return (
        <div className="space-y-5" data-testid="locations-panel">
            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                <h2 className="font-arabic font-black text-lg text-[var(--text)] mb-1 flex items-center gap-2">
                    <Icon name="pin" className="w-5 h-5 text-[var(--primary-text)]" /> {tr("المدن والأحياء")}
                </h2>
                <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-3">
                    {tr("المصدر الوحيد للمواقع بمعرّفات ثابتة — التعديلات تظهر مباشرة في منتقي النشر والبحث ولا تُستبدل عند إعادة الاستيراد.")}
                </p>
                <div className="flex gap-2 flex-wrap">
                    {COUNTRIES.map((cc) => {
                        const stats = overview?.[cc];
                        return (
                            <button type="button"
                                key={cc}
                                data-testid={`locations-country-${cc}`}
                                onClick={() => pickCountry(cc)}
                                className={`rounded-full px-3 py-1.5 min-h-[48px] text-xs font-arabic font-bold border ${country === cc ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}
                            >
                                {cc}{stats ? ` (${stats.total.toLocaleString()})` : ""}
                                {stats?.needs_parent > 0 && (
                                    <span className="ms-1 rounded-full bg-[var(--warning)] text-[var(--on-warning)] px-1.5 py-0.5 text-xs">
                                        {stats.needs_parent}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                    <button type="button" onClick={() => { load(); loadOverview(); }} className={ghostCls} data-testid="locations-refresh">
                        <Icon name="refresh" className="w-4 h-4 inline" /> {tr("تحديث")}
                    </button>
                </div>
                {overviewError && <div className="mt-3"><AdminLoadError message={overviewError} onRetry={loadOverview} testId="locations-overview-error" /></div>}
                {overview?.[country] && (
                    <div className="flex gap-2 flex-wrap mt-3 text-xs font-arabic-body text-[var(--text-muted)]">
                        {LEVELS.map((lv) => (
                            <span key={lv} className="rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] px-2.5 py-1">
                                {levelLabel(lv)}: {(overview[country].levels?.[lv] || 0).toLocaleString()}
                            </span>
                        ))}
                        <span className="rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] px-2.5 py-1">
                            {tr("معطّلة")}: {overview[country].inactive.toLocaleString()}
                        </span>
                        <span className="rounded-full bg-[var(--warning-bg)] bg-[var(--warning)]/20 border border-[var(--warning)] px-2.5 py-1 text-[var(--warning)]">
                            {tr("تحتاج أباً")}: {overview[country].needs_parent.toLocaleString()}
                        </span>
                    </div>
                )}
            </div>

            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                <div className="flex flex-wrap items-center gap-2 mb-3">
                    <div className="flex items-center gap-2 flex-1 min-w-[200px] bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] px-3 py-2">
                        <Icon name="search" className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                        <input aria-label={tr("ابحث في كل مستويات الدولة...")}
                            data-testid="locations-search"
                            value={q}
                            onChange={(e) => setQ(e.target.value.slice(0, 100))} maxLength={100}
                            placeholder={tr("ابحث في كل مستويات الدولة...")}
                            className="flex-1 bg-transparent outline-none text-sm font-arabic-body text-[var(--text)]"
                        />
                        {q && <button type="button" onClick={() => setQ("")} aria-label={tr("مسح")} className="p-0.5 min-h-[48px] min-w-[48px] inline-flex items-center justify-center"><Icon name="close" className="w-4 h-4" /></button>}
                    </div>
                    <select aria-label={tr("المستوى")} data-testid="locations-level" value={level} onChange={(e) => setLevel(LEVELS.includes(e.target.value) ? e.target.value : "")} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] font-arabic">
                        <option value="">{tr("كل المستويات")}</option>
                        {LEVELS.map((lv) => <option key={lv} value={lv}>{levelLabel(lv)}</option>)}
                    </select>
                    <label className="flex items-center gap-1.5 min-h-[48px] text-xs font-arabic font-bold text-[var(--text)] cursor-pointer">
                        <input type="checkbox" data-testid="locations-needs-parent" checked={needsParentOnly} onChange={(e) => setNeedsParentOnly(e.target.checked)} className="accent-[var(--primary)]" />
                        {tr("تحتاج أباً فقط")}
                    </label>
                    <label className="flex items-center gap-1.5 min-h-[48px] text-xs font-arabic font-bold text-[var(--text)] cursor-pointer">
                        <input type="checkbox" checked={includeInactive} onChange={(e) => setIncludeInactive(e.target.checked)} className="accent-[var(--primary)]" />
                        {tr("إظهار المعطّلة")}
                    </label>
                    <button type="button" onClick={startCreate} data-testid="locations-create" className={btnCls}>
                        <Icon name="plus" className="w-4 h-4 inline" /> {tr("إضافة موقع")}
                    </button>
                </div>

                {!searching && (
                    <div className="flex items-center gap-1 flex-wrap mb-3 text-xs font-arabic font-bold">
                        <button type="button" onClick={() => setStack([])} className="text-[var(--primary-text)] hover:underline min-h-[48px] px-2 inline-flex items-center">{country}</button>
                        {stack.map((node, i) => (
                            <span key={node.id} className="flex items-center gap-1">
                                <Icon name="chevronLeft" className="w-4 h-4 text-[var(--text-muted)] rotate-180" />
                                <button type="button" onClick={() => setStack(stack.slice(0, i + 1))} className="text-[var(--primary-text)] hover:underline min-h-[48px] px-2 inline-flex items-center">
                                    {nodeName(node)}
                                </button>
                            </span>
                        ))}
                        <span className="text-[var(--text-muted)] font-arabic-body">({total.toLocaleString()})</span>
                    </div>
                )}
                {searching && (
                    <div className="mb-3 text-xs font-arabic-body text-[var(--text-muted)]">
                        {tr("نتائج البحث")}: {total.toLocaleString()}
                    </div>
                )}

                <div className="max-h-[480px] overflow-y-auto border border-[var(--border)] rounded-xl">
                    {loading ? (
                        <div className="py-10 text-center text-xs text-[var(--text-muted)] font-arabic-body">{tr("جاري التحميل...")}</div>
                    ) : loadError ? (
                        <div className="py-4"><AdminLoadError message={loadError} onRetry={load} testId="locations-load-error" /></div>
                    ) : rows.length === 0 ? (
                        <div className="py-10 text-center text-xs text-[var(--text-muted)] font-arabic-body">{tr("لا توجد نتائج")}</div>
                    ) : rows.map((node) => (
                        <div
                            key={node.id}
                            data-testid={`location-row-${node.id}`}
                            className={`flex items-center gap-2 px-3 py-2.5 border-b border-[var(--border)]/50 last:border-0 ${selected?.id === node.id ? "bg-[var(--primary)]/10" : ""} ${node.active === false ? "opacity-50" : ""}`}
                        >
                            <button type="button"
                                onClick={() => { setQ(""); setLevel(""); setNeedsParentOnly(false); setStack([...stack, node]); }}
                                disabled={searching || node.children_count === 0}
                                className="flex-1 min-w-0 text-start disabled:cursor-default"
                            >
                                <span className="text-sm font-arabic-body font-bold text-[var(--text)] truncate block">{nodeName(node)}</span>
                                <span className="text-xs text-[var(--text-muted)] truncate block">
                                    {(lang === "ar" ? node.path_names_ar : node.path_names_en).join(" ← ")}
                                    {" · "}{levelLabel(node.level)}
                                    {node.children_count > 0 && ` · ${node.children_count} ${tr("فرعي")}`}
                                </span>
                            </button>
                            {node.needs_parent && (
                                <span className="rounded-full bg-[var(--warning)] text-[var(--on-warning)] px-2 py-0.5 text-xs font-arabic font-bold shrink-0">{tr("يحتاج أباً")}</span>
                            )}
                            {node.active === false && (
                                <span className="rounded-full bg-[var(--danger)] text-[var(--on-danger)] px-2 py-0.5 text-xs font-arabic font-bold shrink-0">{tr("معطّل")}</span>
                            )}
                            <button type="button" onClick={() => showDetail(node)} data-testid={`location-detail-${node.id}`} className={ghostCls}>{tr("عرض")}</button>
                            <button type="button" onClick={() => startEdit(node)} data-testid={`location-edit-${node.id}`} className={ghostCls}>{tr("تعديل")}</button>
                            <button type="button" onClick={() => toggleActive(node)} disabled={busy} data-testid={`location-toggle-${node.id}`} className={`${ghostCls} ${node.active === false ? "text-[var(--success)]" : "text-[var(--danger)]"}`}>
                                {node.active === false ? tr("تفعيل") : tr("تعطيل")}
                            </button>
                        </div>
                    ))}
                </div>
            </div>

            {nodeDetail && (
                <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]" data-testid="location-node-detail">
                    <p className="font-arabic font-bold text-sm text-[var(--text)]">
                        {lang === "ar" ? nodeDetail.name_ar : (nodeDetail.name_en || nodeDetail.name_ar)}
                        {" · "}{levelLabel(nodeDetail.level)}
                    </p>
                    <p className="text-xs text-[var(--text-muted)] font-mono" dir="ltr">
                        {nodeDetail.path_ids.join(" / ") || nodeDetail.id}
                    </p>
                </div>
            )}

            {form && (
                <div className="bg-[var(--surface)] rounded-2xl p-4 border-2 border-[var(--primary)]/40" data-testid="locations-form">
                    <h3 className="font-arabic font-black text-base text-[var(--text)] mb-3">
                        {form.mode === "create" ? tr("إضافة موقع جديد") : `${tr("تعديل")}: ${form.name_ar}`}
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <label className="block">
                            <span className="text-xs font-arabic font-bold text-[var(--text-muted)]">{tr("الاسم بالعربية *")}</span>
                            <input data-testid="location-name-ar" value={form.name_ar} onChange={(e) => setForm({ ...form, name_ar: e.target.value.slice(0, 120) })} maxLength={120} className={inputCls} />
                        </label>
                        <label className="block">
                            <span className="text-xs font-arabic font-bold text-[var(--text-muted)]">English name</span>
                            <input data-testid="location-name-en" value={form.name_en} onChange={(e) => setForm({ ...form, name_en: e.target.value.slice(0, 120) })} maxLength={120} className={inputCls} dir="ltr" />
                        </label>
                        {form.mode === "create" && (
                            <label className="block">
                                <span className="text-xs font-arabic font-bold text-[var(--text-muted)]">{tr("المستوى")}</span>
                                <select data-testid="location-level" value={form.level} onChange={(e) => setForm({ ...form, level: LEVELS.includes(e.target.value) ? e.target.value : "adm1" })} className={inputCls}>
                                    {LEVELS.map((lv) => <option key={lv} value={lv}>{levelLabel(lv)}</option>)}
                                </select>
                            </label>
                        )}
                        <label className="block">
                            <span className="text-xs font-arabic font-bold text-[var(--text-muted)]">{tr("أسماء بديلة (مفصولة بفاصلة)")}</span>
                            <input value={form.aliases} onChange={(e) => setForm({ ...form, aliases: e.target.value.slice(0, 2000) })} maxLength={2000} className={inputCls} />
                        </label>
                        <label className="block">
                            <span className="text-xs font-arabic font-bold text-[var(--text-muted)]">{tr("خط العرض")}</span>
                            <input type="number" inputMode="decimal" step="any" min="-90" max="90" value={form.lat} onChange={(e) => setForm({ ...form, lat: e.target.value })} className={inputCls} dir="ltr" />
                        </label>
                        <label className="block">
                            <span className="text-xs font-arabic font-bold text-[var(--text-muted)]">{tr("خط الطول")}</span>
                            <input type="number" inputMode="decimal" step="any" min="-180" max="180" value={form.lng} onChange={(e) => setForm({ ...form, lng: e.target.value })} className={inputCls} dir="ltr" />
                        </label>
                    </div>

                    <div className="mt-3">
                        <span className="text-xs font-arabic font-bold text-[var(--text-muted)]">
                            {tr("الأب الحالي")}: {form.parent_name || tr("بدون أب (جذر)")}
                        </span>
                        <div className="flex gap-2 mt-1.5">
                            <input aria-label={tr("ابحث عن أب جديد للنقل...")}
                                data-testid="location-parent-search"
                                value={parentQ}
                                onChange={(e) => searchParents(e.target.value)}
                                placeholder={tr("ابحث عن أب جديد للنقل...")}
                                className={inputCls}
                            />
                            <button type="button" onClick={() => setForm({ ...form, parent_id: null, parent_name: "" })} className={`${ghostCls} shrink-0`}>
                                {tr("بدون أب")}
                            </button>
                        </div>
                        {parentHits.length > 0 && (
                            <div className="mt-1.5 border border-[var(--border)] rounded-xl max-h-44 overflow-y-auto">
                                {parentHits.map((hit) => (
                                    <button
                                        key={hit.id}
                                        type="button"
                                        onClick={() => {
                                            setForm({ ...form, parent_id: hit.id, parent_name: hit.path_names_ar.join(" ← ") });
                                            setParentHits([]); setParentQ("");
                                        }}
                                        className="w-full text-start px-3 py-2 min-h-[48px] hover:bg-[var(--primary)]/10 border-b border-[var(--border)]/50 last:border-0"
                                    >
                                        <span className="text-sm font-arabic-body text-[var(--text)]">{hit.name_ar}</span>
                                        <span className="text-xs text-[var(--text-muted)] block">{hit.path_names_ar.join(" ← ")} · {levelLabel(hit.level)}</span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>

                    {form.mode === "edit" && (
                        <label className="flex items-center gap-2 mt-3 text-sm font-arabic font-bold text-[var(--text)] cursor-pointer">
                            <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} className="accent-[var(--primary)]" />
                            {tr("مفعّل (يظهر في المنتقي والبحث)")}
                        </label>
                    )}

                    <div className="flex gap-2 mt-4">
                        <button type="button" onClick={submit} disabled={busy} data-testid="location-save" className={btnCls}>
                            {busy ? "..." : tr("حفظ")}
                        </button>
                        <button type="button" onClick={() => { setForm(null); setSelected(null); }} className={ghostCls}>{tr("إلغاء")}</button>
                    </div>
                </div>
            )}
        </div>
    );
}

function nextLevel(level) {
    const idx = LEVELS.indexOf(level);
    return LEVELS[Math.min(idx + 1, LEVELS.length - 1)];
}
