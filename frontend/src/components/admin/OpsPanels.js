import { useCallback, useEffect, useRef, useState } from "react";
import { Coins, Flag, ImageOff, Mail, RefreshCw, Trash2, ScanSearch } from "lucide-react";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { toast } from "sonner";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

// Phase 4 slice 4W-web item 7: admin feature-flags panel
// (GET/PUT /admin/feature-flags) and media-cleanup action panel
// (POST /admin/media-cleanup/scan, POST /admin/media-cleanup/delete,
// GET /admin/media-cleanup/log). Scan never deletes; deletion needs an
// explicit selection + confirmation.

const card = "bg-[var(--surface)] rounded-3xl border border-[var(--border)] p-5";
const muted = "text-xs text-[var(--text-muted)] font-arabic-body";
const btn = "bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-4 py-2 text-xs font-arabic font-bold disabled:opacity-50 inline-flex items-center gap-1.5";
const ghost = "rounded-full px-3 py-1.5 text-xs font-arabic font-bold border border-[var(--border)] text-[var(--text-muted)] disabled:opacity-50 inline-flex items-center gap-1";
const errText = (e, fallback) => (typeof e?.response?.data?.detail === "string" ? e.response.data.detail : fallback);

export function FeatureFlagsPanel() {
    const [liveInfra, setLiveInfra] = useState(null);
    useEffect(() => {
        // Camera-live seam status (honest label; flag off and
        // missing provider legs both read not_configured).
        api.get("/admin/live-infra")
            .then(({ data }) => setLiveInfra(data))
            .catch(() => setLiveInfra(null));
    }, []);
    const [flags, setFlags] = useState(null);
    const [updatedAt, setUpdatedAt] = useState(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState("");
    const load = useCallback(async () => {
        setError("");
        try {
            const { data } = await api.get("/admin/feature-flags");
            setFlags(data?.flags && typeof data.flags === "object" ? data.flags : {});
            setUpdatedAt(data?.updated_at || null);
        } catch (e) { setFlags(null); setError(errText(e, tr("تعذر تحميل أعلام الميزات"))); }
    }, []);
    useEffect(() => { load(); }, [load]);
    const toggle = async (name) => {
        const next = !flags[name];
        setBusy(name);
        try {
            const { data } = await api.put("/admin/feature-flags", { flags: { [name]: next } });
            setFlags(data?.flags && typeof data.flags === "object" ? data.flags : { ...flags, [name]: next });
            setUpdatedAt(data?.updated_at || updatedAt);
            toast.success(tr("تم تحديث أعلام الميزات"));
        } catch (e) { toast.error(errText(e, tr("تعذر تحديث أعلام الميزات"))); }
        finally { setBusy(""); }
    };
    return (
        <div className={card} data-testid="admin-feature-flags-panel">
            <div className="flex items-center gap-2 mb-1">
                <Flag className="w-5 h-5 text-[var(--primary)]" />
                <h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("أعلام تشغيل الميزات")}</h2>
                <button onClick={load} className={`${ghost} ms-auto`}><RefreshCw className="w-3.5 h-3.5" /> {tr("تحديث")}</button>
            </div>
            {updatedAt && <p className={`${muted} mb-3`}>{tr("آخر تحديث")}: {new Date(updatedAt).toLocaleString()}</p>}
            {liveInfra && (
                <p className={`${muted} mb-3`} data-testid="live-infra-status">
                    {tr("بث الكاميرا المباشر")}{": "}
                    {liveInfra.streaming === "configured"
                        ? tr("مهيّأ")
                        : tr("غير مهيّأ — الغرفة نصية فقط")}
                    {" ("}{liveInfra.state}{")"}
                </p>
            )}
            {error ? (
                <div role="alert" className="flex items-center gap-3"><p className="flex-1 text-xs font-arabic-body text-red-600">{error}</p>
                    <button onClick={load} className={ghost}>{tr("إعادة المحاولة")}</button></div>
            ) : flags === null ? <p className={muted}>{tr("جاري التحميل...")}</p>
            : Object.keys(flags).length === 0 ? <p className={muted}>{tr("لا توجد بيانات بعد")}</p>
            : (
                <div className="space-y-2">
                    {Object.entries(flags).map(([name, value]) => (
                        <div key={name} className="flex items-center gap-3 rounded-2xl border border-[var(--border)] p-3" data-testid={`feature-flag-${name}`}>
                            <span className="flex-1 font-mono text-sm text-[var(--text)]" dir="ltr">{name}</span>
                            <span className={`text-[11px] font-arabic font-bold rounded-full px-2 py-1 ${value ? "bg-emerald-500/15 text-emerald-600" : "bg-[var(--surface-elevated)] text-[var(--text-muted)]"}`}>{value ? tr("مفعّل") : tr("معطّل")}</span>
                            <button disabled={busy === name} onClick={() => toggle(name)} className={ghost} data-testid={`feature-flag-toggle-${name}`}>
                                {value ? tr("تعطيل") : tr("تفعيل")}
                            </button>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

export function MediaCleanupPanel() {
    const [scan, setScan] = useState(null);
    const [selected, setSelected] = useState({});
    const [log, setLog] = useState(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState("");
    const loadLog = useCallback(async () => {
        try { const { data } = await api.get("/admin/media-cleanup/log", { params: { limit: 20 } }); setLog(Array.isArray(data?.items) ? data.items : []); }
        catch (_) { setLog(null); }
    }, []);
    useEffect(() => { loadLog(); }, [loadLog]);
    const runScan = async () => {
        setBusy("scan"); setError("");
        try {
            const { data } = await api.post("/admin/media-cleanup/scan", null, { params: { folder: "listings", max_resources: 200 } });
            setScan(data); setSelected({});
        } catch (e) { setScan(null); setError(errText(e, tr("تعذر الفحص"))); }
        finally { setBusy(""); }
    };
    const orphans = Array.isArray(scan?.orphans) ? scan.orphans : [];
    const chosen = orphans.filter((o) => selected[o.public_id]);
    const deleteChosen = async () => {
        if (!chosen.length) return;
        if (!await confirmDialog(`${tr("حذف المحدد")}: ${chosen.length}`)) return;
        setBusy("delete");
        try {
            const { data } = await api.post("/admin/media-cleanup/delete", {
                items: chosen.map((o) => ({ public_id: o.public_id, resource_type: o.resource_type || "image" })),
                confirm: "DELETE_MEDIA",
            });
            toast.success(`${tr("تم حذف الوسائط اليتيمة")}: ${data?.deleted ?? 0}`);
            setScan((s) => s ? { ...s, orphans: orphans.filter((o) => !selected[o.public_id]), orphans_count: Math.max(0, (s.orphans_count || 0) - (data?.deleted || 0)) } : s);
            setSelected({});
            loadLog();
        } catch (e) { toast.error(errText(e, tr("تعذر الحذف"))); }
        finally { setBusy(""); }
    };
    return (
        <div className={`${card} mt-4`} data-testid="admin-media-cleanup-panel">
            <div className="flex items-center gap-2 mb-3">
                <ImageOff className="w-5 h-5 text-[var(--primary)]" />
                <h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("تنظيف الوسائط")}</h2>
                <button disabled={busy === "scan"} onClick={runScan} className={`${btn} ms-auto`} data-testid="media-cleanup-scan">
                    <ScanSearch className="w-4 h-4" /> {busy === "scan" ? tr("جاري التحميل...") : tr("فحص")}
                </button>
            </div>
            {error && <div role="alert" className="flex items-center gap-3 mb-3"><p className="flex-1 text-xs font-arabic-body text-red-600">{error}</p>
                <button onClick={runScan} className={ghost}>{tr("إعادة المحاولة")}</button></div>}
            {scan && (
                <div data-testid="media-cleanup-result">
                    <p className={`${muted} mb-3`}>
                        {tr("تم الفحص")}: {Number(scan.scanned || 0).toLocaleString()} · {tr("الأيتام")}: {Number(scan.orphans_count ?? orphans.length).toLocaleString()}
                    </p>
                    {orphans.length === 0 ? <p className={muted}>{tr("لا توجد عناصر يتيمة")}</p> : (
                        <>
                            <div className="space-y-1.5 max-h-80 overflow-y-auto">
                                {orphans.map((o) => (
                                    <label key={o.public_id} className="flex items-center gap-2 rounded-xl border border-[var(--border)] px-3 py-2 text-xs cursor-pointer" data-testid={`orphan-${o.public_id}`}>
                                        <input type="checkbox" checked={!!selected[o.public_id]} onChange={(e) => setSelected((s) => ({ ...s, [o.public_id]: e.target.checked }))} />
                                        <span className="flex-1 font-mono truncate text-[var(--text)]" dir="ltr">{o.public_id}</span>
                                        <span className={muted}>{o.resource_type || ""}{o.bytes ? ` · ${Math.round(o.bytes / 1024)} KB` : ""}</span>
                                    </label>
                                ))}
                            </div>
                            <button disabled={busy === "delete" || chosen.length === 0} onClick={deleteChosen}
                                className="mt-3 bg-red-600 text-white rounded-full px-4 py-2 text-xs font-arabic font-bold disabled:opacity-50 inline-flex items-center gap-1.5" data-testid="media-cleanup-delete">
                                <Trash2 className="w-3.5 h-3.5" /> {tr("حذف المحدد")} ({chosen.length})
                            </button>
                        </>
                    )}
                </div>
            )}
            <h3 className="font-arabic font-bold text-sm text-[var(--text)] mt-5 mb-2">{tr("سجل التنظيف")}</h3>
            {log === null ? <p className={muted}>{tr("تعذر تحميل البيانات")}</p>
                : log.length === 0 ? <p className={muted}>{tr("لا توجد بيانات بعد")}</p>
                : <div className="space-y-1.5">{log.map((row, i) => (
                    <div key={row.id || i} className="rounded-xl border border-[var(--border)] px-3 py-2 text-xs font-arabic-body text-[var(--text-muted)]">
                        {row.at ? new Date(row.at).toLocaleString() : ""}{row.listing_id ? ` · ${row.listing_id}` : ""}{row.summary ? ` · ${Object.entries(row.summary).map(([k, v]) => `${k}: ${v}`).join(" · ")}` : ""}
                    </div>))}</div>}
        </div>
    );
}

// D3: admin tools with no prior UI — coins grant (POST /admin/coins/grant),
// demo-listings purge (DELETE /admin/demo-listings), digest test
// (POST /admin/digest/test).
export function AdminToolsPanel() {
    const [grant, setGrant] = useState({ user_id: "", amount: "", purpose: "admin_grant" });
    const [busy, setBusy] = useState("");
    // One idempotency key per grant attempt: a retry after a timeout reuses
    // it (no double mint); success rotates it for the next grant.
    const grantKey = useRef(null);
    const input = "w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body";

    const submitGrant = async (e) => {
        e.preventDefault();
        const amount = Number(grant.amount);
        if (!grant.user_id.trim() || !Number.isInteger(amount) || amount <= 0) return;
        if (!grantKey.current) grantKey.current = `admin-grant-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        setBusy("grant");
        try {
            const { data } = await api.post("/admin/coins/grant", {
                user_id: grant.user_id.trim(), amount,
                purpose: grant.purpose.trim() || "admin_grant",
                idempotency_key: grantKey.current,
            });
            grantKey.current = null;
            toast.success(`${tr("تم منح النقاط بنجاح")} · ${tr("النقاط")}: ${data?.balance ?? ""}`);
            setGrant({ user_id: "", amount: "", purpose: "admin_grant" });
        } catch (err) { toast.error(errText(err, tr("تعذر منح النقاط"))); }
        finally { setBusy(""); }
    };

    const deleteDemo = async () => {
        if (!await confirmDialog(tr("سيتم حذف جميع الإعلانات التجريبية نهائياً. متابعة؟"))) return;
        setBusy("demo");
        try {
            const { data } = await api.delete("/admin/demo-listings", { params: { confirm: "DELETE_DEMO" } });
            toast.success(`${tr("تم حذف الإعلانات التجريبية")}: ${data?.deleted ?? 0}`);
        } catch (err) { toast.error(errText(err, tr("تعذر حذف الإعلانات التجريبية"))); }
        finally { setBusy(""); }
    };

    const testDigest = async () => {
        setBusy("digest");
        try {
            const { data } = await api.post("/admin/digest/test");
            if (data?.sent) toast.success(tr("تم إرسال الملخص التجريبي"));
            else toast.error(tr("تعذر إرسال الملخص التجريبي"));
        } catch (err) { toast.error(errText(err, tr("تعذر إرسال الملخص التجريبي"))); }
        finally { setBusy(""); }
    };

    return (
        <div className={`${card} mt-4`} data-testid="admin-tools-panel">
            <div className="flex items-center gap-2 mb-3">
                <Coins className="w-5 h-5 text-[var(--primary)]" />
                <h2 className="font-arabic font-black text-xl text-[var(--text)]">{tr("أدوات الإدارة")}</h2>
            </div>
            <form onSubmit={submitGrant} className="grid sm:grid-cols-4 gap-2" data-testid="admin-coins-grant-form">
                <input aria-label={tr("معرف المستخدم")} required value={grant.user_id} onChange={(e) => setGrant({ ...grant, user_id: e.target.value })}
                    placeholder={tr("معرف المستخدم")} data-testid="admin-coins-user-id" className={input} dir="ltr" />
                <input aria-label={tr("عدد النقاط")} required type="number" min="1" max="1000000" step="1" value={grant.amount}
                    onChange={(e) => setGrant({ ...grant, amount: e.target.value })}
                    placeholder={tr("عدد النقاط")} data-testid="admin-coins-amount" className={input} />
                <input aria-label={tr("الغرض")} value={grant.purpose} maxLength={80} onChange={(e) => setGrant({ ...grant, purpose: e.target.value })}
                    placeholder={tr("الغرض")} data-testid="admin-coins-purpose" className={input} />
                <button disabled={busy === "grant"} className={`${btn} justify-center`} data-testid="admin-coins-grant-submit">
                    <Coins className="w-3.5 h-3.5" /> {busy === "grant" ? tr("جاري التحميل...") : tr("منح النقاط")}
                </button>
            </form>
            <div className="flex flex-wrap gap-2 mt-4">
                <button disabled={busy === "digest"} onClick={testDigest} className={ghost} data-testid="admin-digest-test">
                    <Mail className="w-3.5 h-3.5" /> {busy === "digest" ? tr("جاري التحميل...") : tr("إرسال ملخص يومي تجريبي")}
                </button>
                <button disabled={busy === "demo"} onClick={deleteDemo}
                    className="rounded-full px-3 py-1.5 text-xs font-arabic font-bold border border-red-500/40 text-red-600 disabled:opacity-50 inline-flex items-center gap-1"
                    data-testid="admin-demo-listings-delete">
                    <Trash2 className="w-3.5 h-3.5" /> {busy === "demo" ? tr("جاري التحميل...") : tr("حذف الإعلانات التجريبية")}
                </button>
            </div>
        </div>
    );
}
