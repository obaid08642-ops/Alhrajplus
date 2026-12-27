import { useState, useEffect, useCallback, useRef } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { Trash2, Plus, RefreshCw } from "lucide-react";

const ECONOMY_DEFAULTS = { welcome_coins: 30, referral_coins: 20, share_open_coins: 1, referral_enabled: true, share_rewards_enabled: true, boost_products: [] };

const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const safeCount = (v, cap = 1000000000) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(cap, Math.floor(n)) : 0; };
const safeText = (v, max = 200) => typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "").slice(0, max) : (typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : "");
const safeDetail = (e, fallback) => { const d = e?.response?.data?.detail; return typeof d === "string" && d.trim() ? safeText(d, 300) : fallback; };
const safeId = (v) => { const id = safeText(v, 80).trim(); return /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : ""; };
const safeInt = (v, min, max, fallback) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fallback; };
const safeConfig = (data) => {
    const src = isRecord(data) ? data : {};
    const has = (k) => Object.prototype.hasOwnProperty.call(src, k);
    const seen = new Set(); const products = [];
    if (Array.isArray(src.boost_products)) {
        for (const p of src.boost_products.slice(0, 50)) {
            if (!isRecord(p) || products.length >= 10) continue;
            let id = safeText(p.id, 80).trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
            if (!id || seen.has(id)) { let n = products.length + 1; while (seen.has(`feature_${n}h`)) n += 1; id = `feature_${n}h`; }
            seen.add(id);
            const hours = [1, 2, 24].includes(Number(p.duration_hours)) ? Number(p.duration_hours) : 24;
            products.push({ id, cost: safeInt(p.cost, 1, 1000000, 100), duration_hours: hours, strength: safeInt(p.strength, 1, 100, 1) });
        }
    }
    return {
        welcome_coins: has("welcome_coins") ? safeInt(src.welcome_coins, 0, 100000, 0) : ECONOMY_DEFAULTS.welcome_coins,
        referral_coins: has("referral_coins") ? safeInt(src.referral_coins, 0, 100000, 0) : ECONOMY_DEFAULTS.referral_coins,
        share_open_coins: has("share_open_coins") ? safeInt(src.share_open_coins, 0, 100000, 0) : ECONOMY_DEFAULTS.share_open_coins,
        referral_enabled: has("referral_enabled") ? src.referral_enabled === true : ECONOMY_DEFAULTS.referral_enabled,
        share_rewards_enabled: has("share_rewards_enabled") ? src.share_rewards_enabled === true : ECONOMY_DEFAULTS.share_rewards_enabled,
        boost_products: products,
    };
};

export default function EconomyPanel() {
    const [config, setConfig] = useState(ECONOMY_DEFAULTS);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [notice, setNotice] = useState("");
    const [error, setError] = useState("");
    const loadSeq = useRef(0); const savingRef = useRef(false);
    const load = useCallback(async () => {
        if (savingRef.current) return;
        const seq = ++loadSeq.current;
        setLoading(true); setError("");
        try { const { data } = await api.get("/economy/config"); if (seq === loadSeq.current) setConfig(safeConfig(data)); }
        catch (e) { if (seq === loadSeq.current) setError(safeDetail(e, tr("تعذر تحميل إعدادات الاقتصاد"))); }
        finally { if (seq === loadSeq.current) setLoading(false); }
    }, []);
    useEffect(() => { load(); }, [load]);
    const patchProduct = (index, key, value) => setConfig((old) => ({ ...old, boost_products: (Array.isArray(old.boost_products) ? old.boost_products : []).map((product, i) => i === index && isRecord(product) ? { ...product, [key]: value } : product) }));
    const addProduct = () => setConfig((old) => {
        const list = Array.isArray(old.boost_products) ? old.boost_products.filter(isRecord) : [];
        if (list.length >= 10) return old;
        const ids = new Set(list.map((p) => safeText(p.id, 80).trim().toLowerCase()));
        let n = list.length + 1; while (ids.has(`feature_${n}h`)) n += 1;
        return { ...old, boost_products: [...list, { id: `feature_${n}h`, cost: 100, duration_hours: 24, strength: 1 }] };
    });
    const save = async () => {
        if (savingRef.current) return; savingRef.current = true;
        setSaving(true); setNotice(""); setError("");
        try {
            const payload = safeConfig(config);
            const { data } = await api.put("/admin/economy/config", payload);
            setConfig(isRecord(data) && Object.keys(data).length ? safeConfig(data) : payload); setNotice(tr("تم حفظ إعدادات الاقتصاد"));
        } catch (e) { setError(safeDetail(e, tr("تعذر حفظ الإعدادات. تحقق من حقول المنتجات."))); }
        finally { savingRef.current = false; setSaving(false); }
    };
    return <div className="space-y-4" data-testid="admin-economy-panel">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("الاقتصاد والترويج")}</h2><p className="text-xs text-[var(--text-muted)]">{tr("الـCoins مخصصة للترويج فقط؛ لا توجد مكافآت نقدية أو بوابة شحن.")}</p></div><button type="button" onClick={load} className="min-w-[48px] min-h-[48px] grid place-items-center rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={tr("تحديث")} title={tr("تحديث")}><RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} /></button></div>
        {error && <div className="p-3 rounded-xl bg-red-500/10 text-red-600 text-sm">{error}</div>}{notice && <div className="p-3 rounded-xl bg-emerald-500/10 text-emerald-700 text-sm">{notice}</div>}
        <section className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)] space-y-4"><div className="grid grid-cols-1 sm:grid-cols-3 gap-3">{[["welcome_coins", "Coins الترحيب"], ["referral_coins", "Coins الإحالة المؤهلة"], ["share_open_coins", "Coins فتح المشاركة"]].map(([key, label]) => <label key={key} className="text-sm font-arabic font-bold">{tr(label)}<input type="number" min="0" max="100000" value={config[key]} onChange={(e) => setConfig({ ...config, [key]: e.target.value })} className="block mt-1 w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-xl px-3 min-h-[48px] font-latin" /></label>)}</div><div className="flex flex-wrap gap-5 text-sm"><label className="inline-flex items-center gap-2 min-h-[48px]"><input type="checkbox" className="w-6 h-6" checked={config.referral_enabled === true} onChange={(e) => setConfig({ ...config, referral_enabled: e.target.checked })} />{tr("تفعيل مكافآت الإحالة")}</label><label className="inline-flex items-center gap-2 min-h-[48px]"><input type="checkbox" className="w-6 h-6" checked={config.share_rewards_enabled === true} onChange={(e) => setConfig({ ...config, share_rewards_enabled: e.target.checked })} />{tr("تفعيل مكافآت فتح المشاركة")}</label></div></section>
        <section className="p-4 rounded-2xl bg-[var(--surface)] border border-[var(--border)] space-y-3"><div className="flex items-center justify-between"><div><h3 className="font-arabic font-black text-lg">{tr("منتجات الترويج")}</h3><p className="text-xs text-[var(--text-muted)]">{tr("مدد التمييز المسموحة ساعة أو ساعتان أو 24 ساعة فقط، والتكلفة مضبوطة من الخادم.")}</p></div><button type="button" onClick={addProduct} disabled={config.boost_products.length >= 10} className="flex items-center gap-1 px-3 min-h-[48px] rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] text-sm disabled:opacity-50"><Plus className="w-4 h-4" />{tr("منتج")}</button></div><div className="space-y-2">{config.boost_products.map((product, index) => <div key={`${product.id}-${index}`} className="grid grid-cols-2 sm:grid-cols-[1.7fr_1fr_1fr_1fr_auto] gap-2 items-end p-3 rounded-xl bg-[var(--surface-elevated)]"><label className="text-xs">ID<input value={product.id} maxLength="80" onChange={(e) => patchProduct(index, "id", e.target.value)} className="mt-1 block w-full bg-[var(--surface)] border border-[var(--border)] rounded-lg px-2 py-2 font-mono" /></label><label className="text-xs">{tr("التكلفة")}<input type="number" min="1" max="1000000" value={product.cost} onChange={(e) => patchProduct(index, "cost", e.target.value)} className="mt-1 block w-full bg-[var(--surface)] border border-[var(--border)] rounded-lg px-2 py-2 font-latin" /></label><label className="text-xs">{tr("الساعات")}<select value={product.duration_hours} onChange={(e) => patchProduct(index, "duration_hours", e.target.value)} className="mt-1 block w-full bg-[var(--surface)] border border-[var(--border)] rounded-lg px-2 py-2 font-latin">{[1, 2, 24].map((h) => <option key={h} value={h}>{h}h</option>)}</select></label><label className="text-xs">{tr("القوة")}<input type="number" min="1" max="100" value={product.strength} onChange={(e) => patchProduct(index, "strength", e.target.value)} className="mt-1 block w-full bg-[var(--surface)] border border-[var(--border)] rounded-lg px-2 py-2 font-latin" /></label><button type="button" onClick={() => setConfig((old) => ({ ...old, boost_products: (Array.isArray(old.boost_products) ? old.boost_products : []).filter((_, i) => i !== index) }))} className="min-w-[48px] min-h-[48px] grid place-items-center text-red-600 rounded-lg hover:bg-red-500/10" aria-label={tr("حذف")} title={tr("حذف")}><Trash2 className="w-4 h-4" /></button></div>)}{!loading && config.boost_products.length === 0 && <div className="p-5 text-center text-sm text-[var(--text-muted)]">{tr("لا توجد منتجات؛ أضف منتجاً ثم احفظ.")}</div>}</div><button type="button" onClick={save} disabled={saving || loading || !!error} className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 min-h-[48px] rounded-xl font-arabic font-bold disabled:opacity-50">{saving ? tr("حفظ...") : tr("حفظ إعدادات الاقتصاد")}</button></section>
    </div>;
}

