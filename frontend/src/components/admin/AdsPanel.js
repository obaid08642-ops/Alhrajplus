import { useState, useEffect } from "react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { Trash2, Plus, Globe, Eye, MousePointerClick, Pencil } from "lucide-react";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

export default function AdsPanel() {
    const [ads, setAds] = useState([]);
    const [showForm, setShowForm] = useState(false);
    const initForm = { title: "", image_url: "", link_url: "", placement: "home_top", active: true, country_code: "", ad_type: "image", iframe_url: "", iframe_width: 300, iframe_height: 250 };
    const [form, setForm] = useState(initForm);
    const [editingId, setEditingId] = useState(null);
    const reload = () => api.get("/admin/ads").then(({ data }) => setAds(Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []))).catch(() => setAds([]));
    useEffect(() => { reload(); }, []);
    const create = async (e) => {
        e.preventDefault();
        const payload = { ...form, country_code: form.country_code || null };
        if (editingId) await api.put(`/admin/ads/${editingId}`, payload);
        else await api.post("/admin/ads", payload);
        setForm(initForm);
        setEditingId(null);
        setShowForm(false);
        reload();
    };
    const startEdit = (a) => {
        setEditingId(a.id);
        setForm({ ...initForm, ...a, country_code: a.country_code || "" });
        setShowForm(true);
    };
    const useTripBanner = () => {
        setForm({ ...form, ad_type: "iframe", iframe_url: "https://www.trip.com/partners/ad/DB16696577?Allianceid=8199633&SID=309959147&trip_sub1=alhraj", iframe_width: 300, iframe_height: 250, title: form.title || "Trip.com - حجز طيران وفنادق" }); // i18n-data: stored ad title default
    };
    const remove = async (id) => { if (!await confirmDialog(tr("حذف الإعلان؟"))) return; await api.delete(`/admin/ads/${id}`); reload(); };
    return (
        <div className="space-y-3">
            <button data-testid="new-ad-btn" onClick={() => setShowForm(!showForm)} className="bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2 rounded-full font-arabic font-bold text-sm flex items-center gap-2"><Plus className="w-4 h-4" />{tr(" إضافة بنر إعلاني")}</button>
            {showForm && (
                <form onSubmit={create} className="bg-[var(--surface)] rounded-2xl p-4 border border-[var(--border)] space-y-3 font-arabic-body">
                    {/* Type toggle */}
                    <div className="flex gap-2">
                        <button type="button" onClick={() => setForm({ ...form, ad_type: "image" })} data-testid="ad-type-image" className={`flex-1 py-2 rounded-full text-xs font-arabic font-bold ${form.ad_type === "image" ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "bg-[var(--surface-elevated)] text-[var(--text)]"}`}>{tr("صورة بنر")}</button>
                        <button type="button" onClick={() => setForm({ ...form, ad_type: "iframe" })} data-testid="ad-type-iframe" className={`flex-1 py-2 rounded-full text-xs font-arabic font-bold ${form.ad_type === "iframe" ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "bg-[var(--surface-elevated)] text-[var(--text)]"}`}>{tr("بنر iframe (Trip.com)")}</button>
                    </div>
                    <input aria-label={tr("عنوان الإعلان")} data-testid="ad-title-input" required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder={tr("عنوان الإعلان")} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none" />

                    {form.ad_type === "image" ? (
                        <>
                            <input aria-label={tr("رابط الصورة (https://...)")} data-testid="ad-image-input" required value={form.image_url} onChange={(e) => setForm({ ...form, image_url: e.target.value })} placeholder={tr("رابط الصورة (https://...)")} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none" />
                            <input aria-label={tr("رابط عند الضغط (اختياري)")} value={form.link_url} onChange={(e) => setForm({ ...form, link_url: e.target.value })} placeholder={tr("رابط عند الضغط (اختياري)")} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none" />
                        </>
                    ) : (
                        <>
                            <button type="button" onClick={useTripBanner} data-testid="use-trip-default-btn" className="w-full bg-gradient-to-r from-[#287DFA] to-[#0F58D6] text-white py-2 rounded-xl text-xs font-arabic font-bold">{tr("استخدام بنر Trip.com الافتراضي")}</button>
                            <input aria-label={tr("رابط iframe الكامل (https://trip.com/...)")} data-testid="ad-iframe-url-input" required value={form.iframe_url} onChange={(e) => setForm({ ...form, iframe_url: e.target.value })} placeholder={tr("رابط iframe الكامل (https://trip.com/...)")} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none ltr-text" dir="ltr" />
                            <div className="grid grid-cols-2 gap-2">
                                <input aria-label={tr("العرض (px)")} type="number" value={form.iframe_width} onChange={(e) => setForm({ ...form, iframe_width: parseInt(e.target.value) || 300 })} placeholder={tr("العرض (px)")} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none" />
                                <input aria-label={tr("الارتفاع (px)")} type="number" value={form.iframe_height} onChange={(e) => setForm({ ...form, iframe_height: parseInt(e.target.value) || 250 })} placeholder={tr("الارتفاع (px)")} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none" />
                            </div>
                            <p className="text-[10px] text-[var(--text-muted)] font-arabic-body">{tr("💡 احصل على رابط البنر من لوحة Trip.com → Banner Creation → انسخ الـ src من iframe.")}</p>
                        </>
                    )}

                    <select aria-label={tr("موضع الإعلان")} value={form.placement} onChange={(e) => setForm({ ...form, placement: e.target.value })} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none">
                        <option value="home_top">{tr("الرئيسية - أعلى")}</option>
                        <option value="home_middle">{tr("الرئيسية - وسط")}</option>
                        <option value="home_bottom">{tr("الرئيسية - أسفل")}</option>
                        <option value="listing_bottom">{tr("صفحة المنتج - أسفل")}</option>
                        <option value="sidebar">{tr("شريط جانبي")}</option>
                    </select>
                    <button type="submit" className="bg-[var(--success)] text-white px-4 py-2 rounded-full font-arabic font-bold text-sm">{tr("حفظ")}</button>
                </form>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {ads.map((a) => (
                    <div key={a.id} className="bg-[var(--surface)] rounded-2xl border border-[var(--border)] overflow-hidden">
                        {a.ad_type === "iframe" ? (
                            <div className="w-full h-32 bg-gradient-to-br from-[#287DFA]/20 to-[#0F58D6]/30 flex items-center justify-center">
                                <span className="text-[var(--primary-hover)] font-arabic font-bold text-sm flex items-center gap-1.5"><Globe className="w-4 h-4" /> iframe ({a.iframe_width}×{a.iframe_height})</span>
                            </div>
                        ) : (
                            <img src={a.image_url} alt={a.title} loading="lazy" decoding="async" width={480} height={128} className="w-full h-32 object-cover" />
                        )}
                        <div className="p-3 flex items-center justify-between">
                            <div className="min-w-0 flex-1">
                                <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{a.title}</div>
                                <div className="text-xs text-[var(--text-muted)] font-arabic-body">{a.placement} • {a.ad_type || "image"}</div>
                                <div className="flex gap-3 mt-1 text-[11px] font-latin">
                                    <span className="text-[var(--text-muted)] flex items-center gap-1"><Eye className="w-3.5 h-3.5" /> {a.impressions || 0}</span>
                                    <span className="text-[var(--text-muted)] flex items-center gap-1"><MousePointerClick className="w-3.5 h-3.5" /> {a.clicks || 0}</span>
                                    <span className="font-bold text-[var(--primary)]">CTR {a.ctr || 0}%</span>
                                </div>
                            </div>
                            <span className="flex gap-1 shrink-0">
                                <button data-testid={`edit-ad-${a.id}`} aria-label={tr("تعديل")} onClick={() => startEdit(a)} className="text-[var(--primary)] min-w-11 min-h-11 flex items-center justify-center"><Pencil className="w-4 h-4" /></button>
                                <button data-testid={`del-ad-${a.id}`} aria-label={tr("حذف")} onClick={() => remove(a.id)} className="text-red-500 min-w-11 min-h-11 flex items-center justify-center"><Trash2 className="w-4 h-4" /></button>
                            </span>
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}

