// LocationsPanel — Phase 2 (2C-web) admin tree over the canonical
// locations collection: browse by country/level, global search, the
// needs_parent repair queue, create / rename / move / deactivate via
// /api/locations/admin/*. Edits are admin_edited server-side, so seed
// re-import never overwrites them; deactivation is soft (listings may
// reference the id).
import { useCallback, useEffect, useState } from "react";
import api from "@/lib/api";
import { tr, useI18n } from "@/contexts/I18nContext";
import { toast } from "sonner";
import { ChevronLeft, MapPin, Plus, RefreshCw, Search as SearchIcon, X } from "lucide-react";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

const COUNTRIES = ["SA", "AE", "KW", "QA", "BH", "OM", "EG"];
const LEVELS = ["adm1", "adm2", "adm3", "city"];

function levelLabel(level) {
    return {
        adm1: tr("منطقة / محافظة"),
        adm2: tr("مدينة"),
        adm3: tr("حي"),
        city: tr("قرية / منطقة"),
    }[level] || level;
}

const inputCls = "bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body w-full";
const btnCls = "bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-4 py-2 text-sm font-arabic font-bold disabled:opacity-50";
const ghostCls = "rounded-full px-3 py-1.5 text-xs font-arabic font-bold border border-[var(--border)] text-[var(--text)] disabled:opacity-50";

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
    const [form, setForm] = useState(null); // edit/create draft
    const [parentQ, setParentQ] = useState("");
    const [parentHits, setParentHits] = useState([]);
    const [busy, setBusy] = useState(false);

    const parent = stack.length ? stack[stack.length - 1] : null;
    const searching = Boolean(q.trim() || level || needsParentOnly);

    const loadOverview = useCallback(async () => {
        try {
            const { data } = await api.get("/locations/admin/overview");
            setOverview(data || null);
        } catch (_) { setOverview(null); }
    }, []);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const params = {
                country, limit: 500, include_inactive: includeInactive,
            };
            if (searching) {
                if (q.trim()) params.q = q.trim();
                if (level) params.level = level;
                if (needsParentOnly) params.needs_parent = true;
            } else if (parent) {
                params.parent_id = parent.id;
            }
            const { data } = await api.get("/locations/admin/nodes", { params });
            setRows(data?.items || []);
            setTotal(data?.total || 0);
        } catch (e) {
            setRows([]); setTotal(0);
            toast.error(e.response?.data?.detail || tr("تعذر تحميل المواقع"));
        } finally { setLoading(false); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [country, parent?.id, q, level, needsParentOnly, includeInactive]);

    useEffect(() => { loadOverview(); }, [loadOverview]);
    useEffect(() => {
        const timer = setTimeout(load, q ? 300 : 0);
        return () => clearTimeout(timer);
    }, [load, q]);

    const pickCountry = (cc) => {
        setCountry(cc); setStack([]); setSelected(null); setForm(null);
        setQ(""); setLevel(""); setNeedsParentOnly(false);
    };

    const startCreate = () => {
        setSelected(null);
        setForm({
            mode: "create", level: parent ? nextLevel(parent.level) : "adm1",
            parent_id: parent?.id || null, parent_name: parent?.name_ar || "",
            name_ar: "", name_en: "", aliases: "", lat: "", lng: "",
        });
        setParentQ(""); setParentHits([]);
    };

    const startEdit = (node) => {
        setSelected(node);
        setForm({
            mode: "edit", id: node.id, level: node.level,
            parent_id: node.parent_id || null,
            parent_name: (node.path_names_ar || []).slice(0, -1).join(" ← "),
            name_ar: node.name_ar || "", name_en: node.name_en || "",
            aliases: (node.aliases || []).join(", "),
            lat: node.lat ?? "", lng: node.lng ?? "",
            active: node.active !== false,
        });
        setParentQ(""); setParentHits([]);
    };

    const searchParents = async (text) => {
        setParentQ(text);
        if (text.trim().length < 2) { setParentHits([]); return; }
        try {
            const { data } = await api.get("/locations/admin/nodes", {
                params: { country, q: text.trim(), limit: 20 },
            });
            setParentHits((data?.items || []).filter((n) => n.id !== form?.id));
        } catch (_) { setParentHits([]); }
    };

    const submit = async () => {
        if (!form?.name_ar.trim()) { toast.error(tr("الاسم بالعربية مطلوب")); return; }
        setBusy(true);
        const aliases = form.aliases.split(",").map((a) => a.trim()).filter(Boolean);
        const lat = form.lat === "" ? null : Number(form.lat);
        const lng = form.lng === "" ? null : Number(form.lng);
        try {
            if (form.mode === "create") {
                await api.post("/locations/admin/nodes", {
                    country, level: form.level,
                    parent_id: form.parent_id || null,
                    name_ar: form.name_ar.trim(),
                    name_en: form.name_en.trim() || null,
                    aliases, lat, lng,
                });
                toast.success(tr("تمت إضافة الموقع"));
            } else {
                await api.patch(`/locations/admin/nodes/${form.id}`, {
                    name_ar: form.name_ar.trim(),
                    name_en: form.name_en.trim() || null,
                    aliases, lat, lng,
                    parent_id: form.parent_id || null,
                    active: form.active,
                });
                toast.success(tr("تم حفظ الموقع"));
            }
            setForm(null); setSelected(null);
            await Promise.all([load(), loadOverview()]);
        } catch (e) {
            toast.error(e.response?.data?.detail || tr("تعذر حفظ الموقع"));
        } finally { setBusy(false); }
    };

    const toggleActive = async (node) => {
        setBusy(true);
        try {
            if (node.active === false) {
                await api.patch(`/locations/admin/nodes/${node.id}`, { active: true });
            } else {
                if (!await confirmDialog(`${tr("تعطيل الموقع:")} ${node.name_ar}؟`)) return;
                await api.delete(`/locations/admin/nodes/${node.id}`);
            }
            setForm(null); setSelected(null);
            await Promise.all([load(), loadOverview()]);
        } catch (e) {
            toast.error(e.response?.data?.detail || tr("تعذر حفظ الموقع"));
        } finally { setBusy(false); }
    };

    const nodeName = (node) => (lang === "ar"
        ? node.name_short_ar || node.name_ar
        : node.name_en || node.name_ar);

    return (
        <div className="space-y-5" data-testid="locations-panel">
            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                <h2 className="font-arabic font-black text-lg text-[var(--text)] mb-1 flex items-center gap-2">
                    <MapPin className="w-5 h-5 text-[var(--primary)]" /> {tr("المدن والأحياء")}
                </h2>
                <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-3">
                    {tr("المصدر الوحيد للمواقع بمعرّفات ثابتة — التعديلات تظهر مباشرة في منتقي النشر والبحث ولا تُستبدل عند إعادة الاستيراد.")}
                </p>
                <div className="flex gap-2 flex-wrap">
                    {COUNTRIES.map((cc) => {
                        const stats = overview?.[cc];
                        return (
                            <button
                                key={cc}
                                data-testid={`locations-country-${cc}`}
                                onClick={() => pickCountry(cc)}
                                className={`rounded-full px-3 py-1.5 text-xs font-arabic font-bold border ${country === cc ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}
                            >
                                {cc}{stats ? ` (${stats.total.toLocaleString()})` : ""}
                                {stats?.needs_parent > 0 && (
                                    <span className="ms-1 rounded-full bg-amber-500 text-white px-1.5 py-0.5 text-[9px]">
                                        {stats.needs_parent}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                    <button onClick={() => { load(); loadOverview(); }} className={ghostCls} data-testid="locations-refresh">
                        <RefreshCw className="w-3.5 h-3.5 inline" /> {tr("تحديث")}
                    </button>
                </div>
                {overview?.[country] && (
                    <div className="flex gap-2 flex-wrap mt-3 text-[11px] font-arabic-body text-[var(--text-muted)]">
                        {LEVELS.map((lv) => (
                            <span key={lv} className="rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] px-2.5 py-1">
                                {levelLabel(lv)}: {(overview[country].levels?.[lv] || 0).toLocaleString()}
                            </span>
                        ))}
                        <span className="rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] px-2.5 py-1">
                            {tr("معطّلة")}: {overview[country].inactive.toLocaleString()}
                        </span>
                        <span className="rounded-full bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 px-2.5 py-1 text-amber-700 dark:text-amber-300">
                            {tr("تحتاج أباً")}: {overview[country].needs_parent.toLocaleString()}
                        </span>
                    </div>
                )}
            </div>

            <div className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)]">
                <div className="flex flex-wrap items-center gap-2 mb-3">
                    <div className="flex items-center gap-2 flex-1 min-w-[200px] bg-[var(--surface-elevated)] rounded-xl border border-[var(--border)] px-3 py-2">
                        <SearchIcon className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                        <input aria-label={tr("ابحث في كل مستويات الدولة...")}
                            data-testid="locations-search"
                            value={q}
                            onChange={(e) => setQ(e.target.value)}
                            placeholder={tr("ابحث في كل مستويات الدولة...")}
                            className="flex-1 bg-transparent outline-none text-sm font-arabic-body text-[var(--text)]"
                        />
                        {q && <button onClick={() => setQ("")} className="p-0.5"><X className="w-3.5 h-3.5" /></button>}
                    </div>
                    <select aria-label={tr("المستوى")} data-testid="locations-level" value={level} onChange={(e) => setLevel(e.target.value)} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] font-arabic">
                        <option value="">{tr("كل المستويات")}</option>
                        {LEVELS.map((lv) => <option key={lv} value={lv}>{levelLabel(lv)}</option>)}
                    </select>
                    <label className="flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--text)] cursor-pointer">
                        <input type="checkbox" data-testid="locations-needs-parent" checked={needsParentOnly} onChange={(e) => setNeedsParentOnly(e.target.checked)} className="accent-[var(--primary)]" />
                        {tr("تحتاج أباً فقط")}
                    </label>
                    <label className="flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--text)] cursor-pointer">
                        <input type="checkbox" checked={includeInactive} onChange={(e) => setIncludeInactive(e.target.checked)} className="accent-[var(--primary)]" />
                        {tr("إظهار المعطّلة")}
                    </label>
                    <button onClick={startCreate} data-testid="locations-create" className={btnCls}>
                        <Plus className="w-4 h-4 inline" /> {tr("إضافة موقع")}
                    </button>
                </div>

                {!searching && (
                    <div className="flex items-center gap-1 flex-wrap mb-3 text-xs font-arabic font-bold">
                        <button onClick={() => setStack([])} className="text-[var(--primary)] hover:underline">{country}</button>
                        {stack.map((node, i) => (
                            <span key={node.id} className="flex items-center gap-1">
                                <ChevronLeft className="w-3.5 h-3.5 text-[var(--text-muted)] rotate-180" />
                                <button onClick={() => setStack(stack.slice(0, i + 1))} className="text-[var(--primary)] hover:underline">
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
                    ) : rows.length === 0 ? (
                        <div className="py-10 text-center text-xs text-[var(--text-muted)] font-arabic-body">{tr("لا توجد نتائج")}</div>
                    ) : rows.map((node) => (
                        <div
                            key={node.id}
                            data-testid={`location-row-${node.id}`}
                            className={`flex items-center gap-2 px-3 py-2.5 border-b border-[var(--border)]/50 last:border-0 ${selected?.id === node.id ? "bg-[var(--primary)]/10" : ""} ${node.active === false ? "opacity-50" : ""}`}
                        >
                            <button
                                onClick={() => { setQ(""); setLevel(""); setNeedsParentOnly(false); setStack([...stack, node]); }}
                                disabled={searching || node.children_count === 0}
                                className="flex-1 min-w-0 text-start disabled:cursor-default"
                            >
                                <span className="text-sm font-arabic-body font-bold text-[var(--text)] truncate block">{nodeName(node)}</span>
                                <span className="text-[10px] text-[var(--text-muted)] truncate block">
                                    {(lang === "ar" ? node.path_names_ar : node.path_names_en)?.join(" ← ")}
                                    {" · "}{levelLabel(node.level)}
                                    {node.children_count > 0 && ` · ${node.children_count} ${tr("فرعي")}`}
                                </span>
                            </button>
                            {node.needs_parent && (
                                <span className="rounded-full bg-amber-500 text-white px-2 py-0.5 text-[9px] font-arabic font-bold shrink-0">{tr("يحتاج أباً")}</span>
                            )}
                            {node.active === false && (
                                <span className="rounded-full bg-red-500 text-white px-2 py-0.5 text-[9px] font-arabic font-bold shrink-0">{tr("معطّل")}</span>
                            )}
                            <button onClick={() => startEdit(node)} data-testid={`location-edit-${node.id}`} className={ghostCls}>{tr("تعديل")}</button>
                            <button onClick={() => toggleActive(node)} disabled={busy} data-testid={`location-toggle-${node.id}`} className={`${ghostCls} ${node.active === false ? "text-emerald-600" : "text-red-500"}`}>
                                {node.active === false ? tr("تفعيل") : tr("تعطيل")}
                            </button>
                        </div>
                    ))}
                </div>
            </div>

            {form && (
                <div className="bg-[var(--surface)] rounded-2xl p-4 border-2 border-[var(--primary)]/40" data-testid="locations-form">
                    <h3 className="font-arabic font-black text-base text-[var(--text)] mb-3">
                        {form.mode === "create" ? tr("إضافة موقع جديد") : `${tr("تعديل")}: ${form.name_ar}`}
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <label className="block">
                            <span className="text-[11px] font-arabic font-bold text-[var(--text-muted)]">{tr("الاسم بالعربية *")}</span>
                            <input data-testid="location-name-ar" value={form.name_ar} onChange={(e) => setForm({ ...form, name_ar: e.target.value })} className={inputCls} />
                        </label>
                        <label className="block">
                            <span className="text-[11px] font-arabic font-bold text-[var(--text-muted)]">English name</span>
                            <input data-testid="location-name-en" value={form.name_en} onChange={(e) => setForm({ ...form, name_en: e.target.value })} className={inputCls} dir="ltr" />
                        </label>
                        {form.mode === "create" && (
                            <label className="block">
                                <span className="text-[11px] font-arabic font-bold text-[var(--text-muted)]">{tr("المستوى")}</span>
                                <select data-testid="location-level" value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value })} className={inputCls}>
                                    {LEVELS.map((lv) => <option key={lv} value={lv}>{levelLabel(lv)}</option>)}
                                </select>
                            </label>
                        )}
                        <label className="block">
                            <span className="text-[11px] font-arabic font-bold text-[var(--text-muted)]">{tr("أسماء بديلة (مفصولة بفاصلة)")}</span>
                            <input value={form.aliases} onChange={(e) => setForm({ ...form, aliases: e.target.value })} className={inputCls} />
                        </label>
                        <label className="block">
                            <span className="text-[11px] font-arabic font-bold text-[var(--text-muted)]">{tr("خط العرض")}</span>
                            <input type="number" step="any" value={form.lat} onChange={(e) => setForm({ ...form, lat: e.target.value })} className={inputCls} dir="ltr" />
                        </label>
                        <label className="block">
                            <span className="text-[11px] font-arabic font-bold text-[var(--text-muted)]">{tr("خط الطول")}</span>
                            <input type="number" step="any" value={form.lng} onChange={(e) => setForm({ ...form, lng: e.target.value })} className={inputCls} dir="ltr" />
                        </label>
                    </div>

                    <div className="mt-3">
                        <span className="text-[11px] font-arabic font-bold text-[var(--text-muted)]">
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
                                            setForm({ ...form, parent_id: hit.id, parent_name: (hit.path_names_ar || []).join(" ← ") });
                                            setParentHits([]); setParentQ("");
                                        }}
                                        className="w-full text-start px-3 py-2 hover:bg-[var(--primary)]/10 border-b border-[var(--border)]/50 last:border-0"
                                    >
                                        <span className="text-sm font-arabic-body text-[var(--text)]">{hit.name_ar}</span>
                                        <span className="text-[10px] text-[var(--text-muted)] block">{(hit.path_names_ar || []).join(" ← ")} · {levelLabel(hit.level)}</span>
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
                        <button onClick={submit} disabled={busy} data-testid="location-save" className={btnCls}>
                            {busy ? "..." : tr("حفظ")}
                        </button>
                        <button onClick={() => { setForm(null); setSelected(null); }} className={ghostCls}>{tr("إلغاء")}</button>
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
