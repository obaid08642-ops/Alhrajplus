import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import api, { formatApiError } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useCountry } from "@/contexts/CountryContext";
import { tr as rawTr } from "@/contexts/I18nContext";
import MyListingPicker from "@/components/MyListingPicker";

const BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff\u{e0000}-\u{e007f}]/gu;
function safeStr(v, max = 300) { try { if (typeof v !== "string") return ""; return v.replace(BIDI_RE, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "").slice(0, max); } catch (_) { return ""; } }
function safeNum(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; } catch (_) { return 0; } }
function safeSigned(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; const n = Number(v); return Number.isFinite(n) ? Math.max(-max, Math.min(n, max)) : 0; } catch (_) { return 0; } }
function safeId(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null; } catch (_) { return null; } }
function safePath(v) { try { const s = safeStr(v, 2048).trim(); if (!s.startsWith("/") || s.startsWith("//") || /[\s\\]/.test(s)) return ""; return s; } catch (_) { return ""; } }
function isObj(v) { try { return !!v && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } }
function safeDateStr(v) { try { const s = safeStr(v, 32).slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return ""; const d = new Date(s + "T00:00:00Z"); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : ""; } catch (_) { return ""; } }
function safeCountry(v) { try { const s = String(v || ""); return /^[A-Za-z]{2}$/.test(s) ? s.toUpperCase() : undefined; } catch (_) { return undefined; } }

const tr = (v) => { try { const r = rawTr(v); return typeof r === "string" ? safeStr(r, 2000) : v; } catch (_) { return v; } };
function cleanItems(raw, mapFn) {
    const out = [], seen = new Set();
    if (!Array.isArray(raw)) return out;
    for (const it of raw.slice(0, 200)) { try {
        if (!isObj(it)) continue;
        const id = safeId(it.id); if (!id || seen.has(id)) continue;
        const mapped = mapFn(it, id); if (!mapped) continue;
        seen.add(id); out.push(mapped);
    } catch (_) {} }
    return out;
}
function cleanTrend(raw) {
    try {
        if (!isObj(raw)) return null;
        const series = [], seen = new Set();
        for (const p of (Array.isArray(raw.series) ? raw.series : []).slice(0, 60)) { try {
            if (!isObj(p)) continue;
            const month = safeStr(p.month, 7);
            if (!/^\d{4}-\d{2}$/.test(month) || seen.has(month)) continue;
            seen.add(month);
            series.push({ month, gated: p.gated === true,
                median_price: safeNum(p.median_price), sample_size: safeNum(p.sample_size, 1e9) });
        } catch (_) {} }
        return { series, label: safeStr(raw.label, 1000) };
    } catch (_) { return null; }
}
function cleanAnalytics(raw) {
    try {
        if (!isObj(raw) || !isObj(raw.totals)) return null;
        return { totals: { impressions: safeNum(raw.totals.impressions, 1e12),
            views: safeNum(raw.totals.views, 1e12), contacts: safeNum(raw.totals.contacts, 1e12) },
            note: safeStr(raw.note, 1000) };
    } catch (_) { return null; }
}

// Reaudit 2026-12-12 gaps hub: bulk dealer import, illustrative
// finance calculator, price trends, seller analytics, auto-reply,
// bundle preset, scheduled renew, shared collections,
// trade-ins. Owner model: no payments/escrow, everything free,
// every derived number labelled.

function Section({ title, children, testId }) {
    return (
        <section data-testid={testId} className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-3">
            <h2 className="font-arabic font-black text-base text-[var(--text)]">{title}</h2>
            {children}
        </section>
    );
}

const inputCls = "w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)]";
const btnCls = "rounded-xl bg-[var(--primary)] text-[var(--on-primary)] px-4 py-2 text-sm font-bold disabled:opacity-50";

export default function ReauditGapsPage({ embedded = false } = {}) {
    const { user } = useAuth();
    const { country } = useCountry();
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [csv, setCsv] = useState("");
    const [preview, setPreview] = useState(null);
    const [calc, setCalc] = useState({ price: "", down_payment: "", months: 12, annual_rate_pct: "", fees: "" });
    const [calcOut, setCalcOut] = useState(null);
    const [trend, setTrend] = useState(null);
    const [analytics, setAnalytics] = useState(null);
    const [autoReply, setAutoReply] = useState({ enabled: false, template: "" });
    const [tiers, setTiers] = useState({ 2: "", 3: "", 5: "" });
    const [collections, setCollections] = useState([]);
    const [collectionTitle, setCollectionTitle] = useState("");
    const [collectionDetail, setCollectionDetail] = useState(null);
    const [invitePath, setInvitePath] = useState("");
    const [tradeIns, setTradeIns] = useState([]);
    const [importRuns, setImportRuns] = useState([]);
    const [importReport, setImportReport] = useState(null);
    const [scheduledRenews, setScheduledRenews] = useState([]);
    const [places, setPlaces] = useState("");
    const [placeResults, setPlaceResults] = useState([]);
    const [listingId, setListingId] = useState("");
    const [sharePack, setSharePack] = useState(null);
    const [entityName, setEntityName] = useState("");
    const [entity, setEntity] = useState(null);
    const busyRef = useRef(new Set());
    const cc = safeCountry(country);
    const lid = safeId(listingId);
    const begin = (k) => { if (busyRef.current.has(k)) return false; busyRef.current.add(k); return true; };
    const end = (k) => busyRef.current.delete(k);

    const fail = (e) => { let msg = ""; try { msg = formatApiError(e?.response?.data?.detail); } catch (_) { msg = ""; }
        setError(safeStr(msg, 1000) || tr("تعذر تنفيذ الإجراء")); };
    const searchPlaces = async () => {
        if (!begin("places")) return;
        setError("");
        try {
            const r = await api.get("/search/multi-location", { params: { locations: safeStr(places, 500), country_code: cc } });
            setPlaceResults(cleanItems(r?.data?.items, (i, id) => ({ id, title: safeStr(i.title, 300) })));
        } catch (e) { fail(e); } finally { end("places"); }
    };
    const loadSharePack = async () => {
        if (!lid || !begin("share")) return;
        setError("");
        try {
            const r = await api.get(`/listings/${lid}/share-pack`, { params: { country_code: cc } });
            setSharePack(isObj(r?.data) ? { qr_payload: safeStr(r.data.qr_payload, 2048) } : null);
        } catch (e) { fail(e); } finally { end("share"); }
    };
    const tradeIn = async () => {
        if (!lid || !begin("trade")) return;
        setError("");
        try {
            await api.post(`/listings/${lid}/trade-in`, {
                trade_in_value: 0, trade_in_title: tr("طلبات الاستبدال"), country_code: cc,
            });
            setNotice(tr("طلبات الاستبدال"));
        } catch (e) { fail(e); } finally { end("trade"); }
    };
    const scheduleRenew = async () => {
        if (!lid || !begin("renew")) return;
        setError("");
        try {
            await api.post("/seller/scheduled-renew", {
                listing_id: lid,
                run_at: new Date(Date.now() + 86400000).toISOString(),
            });
            setNotice(tr("أدوات البائع والبحث"));
        } catch (e) { fail(e); } finally { end("renew"); }
    };
    const previewReply = async () => {
        if (!begin("previewReply")) return;
        setError("");
        try {
            const r = await api.post("/seller/auto-reply/preview",
                { enabled: autoReply.enabled === true, template: safeStr(autoReply.template, 2000) });
            setNotice(safeStr(r?.data?.preview, 2000));
        } catch (e) { fail(e); } finally { end("previewReply"); }
    };
    const joinCollection = async (id) => {
        const cid = safeId(id);
        if (!cid || !lid || !begin("join")) return;
        setError("");
        try {
            await api.post(`/collections/${cid}/join`, {});
            await api.post(`/collections/${cid}/items`, { listing_id: lid });
            load();
        } catch (e) { fail(e); } finally { end("join"); }
    };
    const openCollection = async (id) => {
        const cid = safeId(id);
        if (!cid || !begin("collection-open")) return;
        setError("");
        try {
            const r = await api.get(`/collections/${cid}`);
            const d = isObj(r?.data) ? r.data : {};
            setCollectionDetail({
                id: cid, title: safeStr(d.title, 300),
                is_owner: d.is_owner === true,
                member_count: safeNum(d.member_count, 1e6),
                member_ids: (Array.isArray(d.member_ids) ? d.member_ids : []).map((m) => safeId(m)).filter(Boolean).slice(0, 100),
                listings: cleanItems(d.listings, (l, lid2) => ({ id: lid2, title: safeStr(l.title, 300) })),
            });
        } catch (e) { fail(e); } finally { end("collection-open"); }
    };
    const collectionAction = async (key, fn, after) => {
        if (!collectionDetail?.id || !begin(key)) return;
        setError("");
        try { const r = await fn(collectionDetail.id); if (after) after(r); }
        catch (e) { fail(e); } finally { end(key); }
    };
    const inviteCollection = () => collectionAction("collection-invite",
        (cid) => api.post(`/collections/${cid}/invite`, {}),
        (r) => setInvitePath(safePath(r?.data?.invite_path)));
    const leaveCollection = () => collectionAction("collection-leave",
        (cid) => api.post(`/collections/${cid}/leave`, {}),
        () => { setCollectionDetail(null); load(); });
    const removeCollectionItem = (listingId) => {
        const itemId = safeId(listingId);
        if (!itemId) return;
        collectionAction("collection-item",
            (cid) => api.delete(`/collections/${cid}/items/${itemId}`),
            () => openCollection(collectionDetail.id));
    };
    const removeCollectionMember = (memberId) => {
        const mid = safeId(memberId);
        if (!mid) return;
        collectionAction("collection-member",
            (cid) => api.delete(`/collections/${cid}/members/${mid}`),
            () => openCollection(collectionDetail.id));
    };
    const loadImportReport = async (id) => {
        const rid = safeId(id);
        if (!rid || !begin("import-report")) return;
        setError("");
        try {
            const r = await api.get(`/seller/import-runs/${rid}/report`);
            const d = isObj(r?.data) ? r.data : {};
            setImportReport({ id: rid, total: safeNum(d.total, 1e9),
                valid: safeNum(d.valid, 1e9), invalid: safeNum(d.invalid, 1e9),
                created: safeNum(d.created, 1e9), updated: safeNum(d.updated, 1e9),
                rows: (Array.isArray(d.rows) ? d.rows : []).slice(0, 20).map((row) => ({
                    external_id: safeStr(row?.external_id, 80),
                    errors: (Array.isArray(row?.errors) ? row.errors : [])
                        .map((e) => safeStr(e, 120)).filter(Boolean).slice(0, 5),
                })) });
        } catch (e) { fail(e); } finally { end("import-report"); }
    };
    const cancelScheduledRenew = async (id) => {
        const rid = safeId(id);
        if (!rid || !begin("renew-cancel")) return;
        setError("");
        try {
            await api.delete(`/seller/scheduled-renew/${rid}`);
            setScheduledRenews((rows) => rows.map((r) =>
                (r.id === rid ? { ...r, status: "cancelled" } : r)));
        } catch (e) { fail(e); } finally { end("renew-cancel"); }
    };
    const loadEntity = async () => {
        const slug = safeStr(entityName, 200).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
        if (!slug || !begin("entity")) return;
        setError("");
        try {
            const kind = "compound";
            const r = await api.get(`/entities/${kind}/${slug}`, { params: { country_code: cc } });
            setEntity(isObj(r?.data) ? { name: safeStr(r.data.name, 300),
                capsule: { listing_count: safeNum(isObj(r.data.capsule) ? r.data.capsule.listing_count : 0, 1e12) } } : null);
            const uid = safeId(user?.id);
            const preset = uid ? await api.get(`/sellers/${uid}/bundle-preset`, { params: { country_code: cc } }).catch(() => null) : null;
            if (isObj(preset?.data?.tiers)) setTiers({ 2: safeNum(preset.data.tiers["2"], 100) || "",
                3: safeNum(preset.data.tiers["3"], 100) || "", 5: safeNum(preset.data.tiers["5"], 100) || "" });
        } catch (e) { fail(e); } finally { end("entity"); }
    };


    const load = useCallback(async () => {
        try {
            const [t, a, ar, col, ti, ir, sr] = await Promise.all([
                api.get("/market/price-trend", { params: { country_code: cc, months: 12 } }).catch(() => null),
                user ? api.get("/seller/analytics", { params: { days: 30 } }).catch(() => null) : null,
                user ? api.get("/seller/auto-reply").catch(() => null) : null,
                user ? api.get("/collections/mine").catch(() => null) : null,
                user ? api.get("/seller/trade-ins").catch(() => null) : null,
                user ? api.get("/seller/import-runs").catch(() => null) : null,
                user ? api.get("/seller/scheduled-renews").catch(() => null) : null,
            ]);
            if (t) setTrend(cleanTrend(t.data));
            if (a) setAnalytics(cleanAnalytics(a.data));
            if (ar) setAutoReply({ enabled: isObj(ar.data) && ar.data.enabled === true,
                template: isObj(ar.data) ? safeStr(ar.data.template, 2000) : "" });
            if (col) setCollections(cleanItems(col.data?.items, (c, id) => ({ id,
                title: safeStr(c.title, 300),
                listings: cleanItems(c.listings, (l, lid2) => ({ id: lid2 })) })));
            if (ti) setTradeIns(cleanItems(ti.data?.items, (x, id) => ({ id,
                trade_in_title: safeStr(x.trade_in_title, 300),
                estimated_difference: safeSigned(x.estimated_difference) })));
            if (ir) setImportRuns(cleanItems(ir.data?.items, (x, id) => ({ id,
                mode: safeStr(x.mode, 40), total: safeNum(x.total, 1e9),
                valid: safeNum(x.valid, 1e9), invalid: safeNum(x.invalid, 1e9),
                created: safeNum(x.created, 1e9), updated: safeNum(x.updated, 1e9),
                created_at: safeStr(x.created_at, 64) })));
            if (sr) setScheduledRenews(cleanItems(sr.data?.items, (x, id) => ({ id,
                title: safeStr(x.title, 300), run_at: safeStr(x.run_at, 64),
                status: safeStr(x.status, 40), error: safeStr(x.error, 200) })));
        } catch (e) { fail(e); }
    }, [cc, user]);
    useEffect(() => { load(); }, [load]);

    const bulkPreview = async () => {
        if (!begin("bulkPreview")) return;
        setError(""); setNotice("");
        try {
            if (typeof csv === "string" && csv.length > 500000) {
                setError(tr("الملف أكبر من الحد — قسّمه إلى 200 صف في المرة")); return;
            }
            const r = await api.post("/seller/bulk-import/preview", { csv_text: csv, country_code: cc });
            setPreview(isObj(r?.data) ? { valid: safeNum(r.data.valid, 1e9),
                total: safeNum(r.data.total, 1e9), invalid: safeNum(r.data.invalid, 1e9),
                report_path: safeStr(r.data.report_path, 300),
                rows: Array.isArray(r.data.rows) ? r.data.rows.slice(0, 200) : [] } : null);
        } catch (e) { fail(e); } finally { end("bulkPreview"); }
    };
    const bulkCommit = async () => {
        if (!preview || !begin("bulkCommit")) return;
        setError("");
        try {
            if (typeof csv === "string" && csv.length > 500000) {
                setError(tr("الملف أكبر من الحد — قسّمه إلى 200 صف في المرة")); return;
            }
            const r = await api.post("/seller/bulk-import/commit", { csv_text: csv, country_code: cc });
            if (r?.data?.report_path) {
                setPreview((prev) => ({ ...(prev || {}),
                    report_path: safeStr(r.data.report_path, 300),
                    rows: Array.isArray(r.data.results) ? r.data.results.slice(0, 200) : [] }));
            }
            setNotice(`${tr("تم الاستيراد")}: ${safeNum(r?.data?.created, 1e9)} / ${safeNum(r?.data?.updated, 1e9)} / ${safeNum(r?.data?.deleted, 1e9)}`);
            setPreview(null);
        } catch (e) { fail(e); } finally { end("bulkCommit"); }
    };
    const runCalc = async () => {
        const price = safeNum(calc.price), down = safeNum(calc.down_payment);
        const months = Math.floor(safeNum(calc.months, 360));
        const rate = safeNum(calc.annual_rate_pct, 100), fees = safeNum(calc.fees);
        if (!price || down > price || !months || !begin("calc")) { if (price) setError(tr("تعذر تنفيذ الإجراء")); return; }
        setError("");
        try {
            const r = await api.post("/tools/finance-calculator", {
                price, down_payment: down, months, annual_rate_pct: rate, fees,
            });
            setCalcOut(isObj(r?.data) ? { monthly_payment: safeNum(r.data.monthly_payment),
                total_cost: safeNum(r.data.total_cost), label: safeStr(r.data.label, 1000) } : null);
        } catch (e) { fail(e); } finally { end("calc"); }
    };
    const saveAutoReply = async () => {
        if (!begin("autoReply")) return;
        setError("");
        try {
            await api.put("/seller/auto-reply",
                { enabled: autoReply.enabled === true, template: safeStr(autoReply.template, 2000) });
            setNotice(tr("تم حفظ الرد الآلي"));
        } catch (e) { fail(e); } finally { end("autoReply"); }
    };
    const saveTiers = async () => {
        if (!begin("tiers")) return;
        setError("");
        const body = {};
        [2, 3, 5].forEach((k) => { const v = tiers[k];
            if (v !== "" && v != null) body[k] = safeNum(v, 100); });
        try {
            await api.put("/seller/bundle-preset", { tiers: body, country_code: cc });
            setNotice(tr("تم حفظ خصم الحزمة"));
        } catch (e) { fail(e); } finally { end("tiers"); }
    };
    const createCollection = async () => {
        const title = safeStr(collectionTitle, 300).trim();
        if (!title || !begin("createCollection")) return;
        setError("");
        try {
            await api.post("/collections", { title, listing_ids: [], country_code: cc });
            setCollectionTitle(""); load();
        } catch (e) { fail(e); } finally { end("createCollection"); }
    };

    const Wrapper = embedded ? "div" : "main";
    const Heading = embedded ? "h2" : "h1";
    return (
        <Wrapper className={embedded ? "space-y-4" : "max-w-3xl mx-auto px-3 sm:px-6 py-5 pb-24 space-y-4"}>
            <Heading className="font-arabic font-black text-xl text-[var(--text)]">{tr("أدوات البائع والبحث")}</Heading>
            {!embedded && (
                <nav data-testid="seller-hub-tabs" className="flex gap-2" aria-label={tr("لوحة البائع وأدواته")}>
                    <Link to="/seller-dashboard" data-testid="seller-dashboard-tab" className="rounded-full px-4 py-2 text-sm font-arabic font-bold border bg-[var(--surface)] border-[var(--border)] text-[var(--text)]">{tr("لوحة البائع")}</Link>
                    <Link to="/seller-tools" data-testid="seller-tools-tab" aria-current="page" className="rounded-full px-4 py-2 text-sm font-arabic font-bold border bg-[var(--primary)] text-[var(--primary-fg)] border-transparent">{tr("أدوات البائع والبحث")}</Link>
                </nav>
            )}
            {error ? <p role="alert" className="text-sm text-[var(--danger)]">{error}</p> : null}
            {notice ? <p className="text-sm text-[var(--success)]">{notice}</p> : null}

            {user ? (
                <Section title={tr("استيراد إعلانات جماعي للمعارض")} testId="bulk-import">
                    <p className="text-xs text-[var(--text-muted)]">{tr("الصق CSV بعناوين: external_id,title,description,price,category,city — المعاينة قبل النشر، وكل صف يمر ببوابات الإشراف")}</p>
                    <textarea aria-label={tr("استيراد إعلانات جماعي للمعارض")} className={inputCls} rows={6} value={csv} onChange={(e) => setCsv(e.target.value)} dir="ltr" />
                    <div className="flex flex-wrap gap-2 items-center">
                        <label className={btnCls}>
                            {tr("رفع ملف CSV")}
                            <input type="file" accept=".csv,text/csv" className="hidden" data-testid="bulk-import-file"
                                onChange={(e) => {
                                    const f = e.target.files && e.target.files[0];
                                    if (!f) return;
                                    if (f.size > 500000) { setError(tr("الملف أكبر من الحد — قسّمه إلى 200 صف في المرة")); return; }
                                    f.text().then((text) => setCsv(text)).catch(() => setError(tr("تعذر تنفيذ الإجراء")));
                                }} />
                        </label>
                        <button type="button" className={btnCls} data-testid="bulk-import-template"
                            onClick={() => {
                                const tpl = "external_id,title,description,price,category,subcategory,city,district,images\nSKU-1,عنوان الإعلان,وصف تفصيلي,1000,cars,,cairo,,\"https://example.com/1.jpg|https://example.com/2.jpg\"\n"; // i18n-data: label/sample translated at render
                                const a = document.createElement("a");
                                a.href = URL.createObjectURL(new Blob([tpl], { type: "text/csv" }));
                                a.download = "shaary-import-template.csv"; a.click();
                                URL.revokeObjectURL(a.href);
                            }}>{tr("تنزيل قالب CSV")}</button>
                        {preview?.report_path ? (
                            <button type="button" className={btnCls} data-testid="bulk-import-report"
                                onClick={async () => {
                                    try {
                                        const r = await api.get(preview.report_path.replace(/^\/api/, ""));
                                        const a = document.createElement("a");
                                        a.href = URL.createObjectURL(new Blob([JSON.stringify(r.data, null, 2)], { type: "application/json" }));
                                        a.download = "shaary-import-report.json"; a.click();
                                        URL.revokeObjectURL(a.href);
                                    } catch (_) { setError(tr("تعذر تنفيذ الإجراء")); }
                                }}>{tr("تنزيل تقرير الأخطاء")}</button>
                        ) : null}
                    </div>
                    <p className="text-xs text-[var(--text-muted)]">{tr("حتى 200 صف في المرة؛ صور الاستيراد روابط HTTPS وتظهر بعد إشراف الإعلان")}</p>
                    {preview?.rows?.filter((r) => r && Array.isArray(r.errors) && r.errors.length).slice(0, 20).map((r, i) => (
                        <p key={i} className="text-xs text-[var(--danger)]" dir="ltr">
                            {safeStr(r.external_id, 80)}: {r.errors.map((e) => safeStr(e, 80)).join(", ")}
                        </p>
                    ))}
                    <div className="flex gap-2">
                        <button type="button" className={btnCls} onClick={bulkPreview}>{tr("معاينة")}</button>
                        <button type="button" className={btnCls} disabled={!preview} onClick={bulkCommit}>{tr("تنفيذ الاستيراد")}</button>
                    </div>
                    {preview ? (
                        <p className="text-sm text-[var(--text)]">
                            {tr("صفوف صالحة")}: {preview.valid} / {preview.total}
                            {preview.invalid ? ` — ${tr("غير صالحة")}: ${preview.invalid}` : ""}
                        </p>
                    ) : null}
                </Section>
            ) : null}

            <Section title={tr("حاسبة تمويل توضيحية")} testId="finance-calc">
                <div className="grid grid-cols-2 gap-2">
                    <input aria-label={tr("السعر")} className={inputCls} type="number" placeholder={tr("السعر")} value={calc.price} onChange={(e) => setCalc({ ...calc, price: e.target.value })} />
                    <input aria-label={tr("الدفعة الأولى")} className={inputCls} type="number" placeholder={tr("الدفعة الأولى")} value={calc.down_payment} onChange={(e) => setCalc({ ...calc, down_payment: e.target.value })} />
                    <input aria-label={tr("عدد الأشهر")} className={inputCls} type="number" placeholder={tr("عدد الأشهر")} value={calc.months} onChange={(e) => setCalc({ ...calc, months: e.target.value })} />
                    <input aria-label={tr("النسبة السنوية")} className={inputCls} type="number" placeholder={tr("النسبة السنوية")} value={calc.annual_rate_pct} onChange={(e) => setCalc({ ...calc, annual_rate_pct: e.target.value })} />
                </div>
                <button type="button" className={btnCls} onClick={runCalc}>{tr("احسب")}</button>
                {calcOut ? (
                    <div className="text-sm text-[var(--text)] space-y-1">
                        <p>{tr("القسط الشهري التوضيحي")}: {calcOut.monthly_payment}</p>
                        <p>{tr("إجمالي التكلفة التوضيحية")}: {calcOut.total_cost}</p>
                        <p className="text-xs text-[var(--text-muted)]">{calcOut.label}</p>
                    </div>
                ) : null}
            </Section>

            <Section title={tr("اتجاهات الأسعار")} testId="price-trend">
                {trend ? (
                    <ul className="text-sm text-[var(--text)] space-y-1">
                        {trend.series.map((p) => (
                            <li key={p.month}>{p.month}: {p.gated ? tr("بيانات غير كافية بعد") : p.median_price} ({p.sample_size})</li>
                        ))}
                    </ul>
                ) : <p className="text-sm text-[var(--text-muted)]">{tr("بيانات غير كافية بعد")}</p>}
                {trend ? <p className="text-xs text-[var(--text-muted)]">{trend.label}</p> : null}
            </Section>

            {user && analytics ? (
                <Section title={tr("تحليلات البائع")} testId="seller-analytics">
                    <p className="text-sm text-[var(--text)]">
                        {tr("انطباعات")}: {analytics.totals.impressions} — {tr("مشاهدات")}: {analytics.totals.views} — {tr("تواصل")}: {analytics.totals.contacts}
                    </p>
                    <p className="text-xs text-[var(--text-muted)]">{analytics.note}</p>
                </Section>
            ) : null}

            {user ? (
                <Section title={tr("رد آلي بموافقتك")} testId="auto-reply">
                    <label className="flex items-center gap-2 text-sm text-[var(--text)]">
                        <input type="checkbox" checked={autoReply.enabled} onChange={(e) => setAutoReply({ ...autoReply, enabled: e.target.checked })} />
                        {tr("تفعيل الرد الآلي على سؤال التوفر")}
                    </label>
                    <textarea aria-label={tr("رد آلي بموافقتك")} className={inputCls} rows={3} value={autoReply.template}
                        placeholder={tr("نعم، {title} ما زال متاحًا بسعر {price} في {city}")}
                        onChange={(e) => setAutoReply({ ...autoReply, template: e.target.value })} />
                    <button type="button" className={btnCls} onClick={saveAutoReply}>{tr("حفظ")}</button>
                </Section>
            ) : null}

            {user ? (
                <Section title={tr("خصم حزمة معد مسبقًا")} testId="bundle-preset">
                    <div className="grid grid-cols-3 gap-2">
                        {[2, 3, 5].map((n) => (
                            <input key={n} aria-label={`${n}+`} className={inputCls} type="number" placeholder={`${n}+ %`}
                                value={tiers[n]} onChange={(e) => setTiers({ ...tiers, [n]: e.target.value })} />
                        ))}
                    </div>
                    <button type="button" className={btnCls} onClick={saveTiers}>{tr("حفظ")}</button>
                </Section>
            ) : null}

            {user ? (
                <Section title={tr("مجموعات مشتركة")} testId="collections">
                    <div className="flex gap-2">
                        <input aria-label={tr("مجموعات مشتركة")} className={inputCls} value={collectionTitle}
                            placeholder={tr("اسم المجموعة")} onChange={(e) => setCollectionTitle(e.target.value)} />
                        <button type="button" className={btnCls} onClick={createCollection}>{tr("إنشاء")}</button>
                    </div>
                    <ul className="text-sm text-[var(--text)] space-y-2">
                        {collections.map((c) => (
                            <li key={c.id} className="flex items-center justify-between gap-2">
                                <span>{c.title} ({(c.listings || []).length})</span>
                                <button type="button" className={btnCls} onClick={() => openCollection(c.id)}>{tr("عرض")}</button>
                            </li>
                        ))}
                    </ul>
                    {collectionDetail ? (
                        <div className="space-y-2" data-testid="collection-detail">
                            <p className="text-sm font-bold text-[var(--text)]">{collectionDetail.title} · {collectionDetail.member_count}</p>
                            <ul className="text-sm text-[var(--text)] space-y-1">
                                {collectionDetail.listings.map((l) => (
                                    <li key={l.id} className="flex items-center justify-between gap-2">
                                        <span>{l.title || l.id}</span>
                                        <button type="button" className={btnCls} onClick={() => removeCollectionItem(l.id)}>{tr("إزالة")}</button>
                                    </li>
                                ))}
                            </ul>
                            {collectionDetail.is_owner ? (
                                <>
                                    <button type="button" className={btnCls} onClick={inviteCollection}>{tr("رابط دعوة")}</button>
                                    {invitePath ? <p className="text-sm text-[var(--text)] break-all" dir="ltr">{invitePath}</p> : null}
                                    <ul className="text-sm text-[var(--text)] space-y-1">
                                        {collectionDetail.member_ids.map((mid) => (
                                            <li key={mid} className="flex items-center justify-between gap-2">
                                                <span className="font-mono text-xs">{mid}</span>
                                                <button type="button" className={btnCls} onClick={() => removeCollectionMember(mid)}>{tr("إزالة عضو")}</button>
                                            </li>
                                        ))}
                                    </ul>
                                </>
                            ) : (
                                <button type="button" className={btnCls} onClick={leaveCollection}>{tr("مغادرة المجموعة")}</button>
                            )}
                        </div>
                    ) : null}
                </Section>
            ) : null}

            {user ? (
                <Section title={tr("استيراد إعلانات جماعي للمعارض")} testId="import-runs">
                    {importRuns.length === 0 ? (
                        <p className="text-sm text-[var(--text-muted)]">{tr("لا توجد بيانات بعد")}</p>
                    ) : (
                        <ul className="text-sm text-[var(--text)] space-y-2">
                            {importRuns.map((run) => (
                                <li key={run.id} className="flex flex-wrap items-center justify-between gap-2">
                                    <span>{run.mode} · {run.valid}/{run.total}
                                        {run.invalid ? ` · ${tr("غير صالحة")}: ${run.invalid}` : ""}
                                        {run.created_at ? ` · ${run.created_at.slice(0, 10)}` : ""}</span>
                                    <button type="button" className={btnCls}
                                        onClick={() => loadImportReport(run.id)}>{tr("عرض")}</button>
                                </li>
                            ))}
                        </ul>
                    )}
                    {importReport ? (
                        <div className="text-sm text-[var(--text)] space-y-1" data-testid="import-run-report">
                            <p>{tr("صفوف صالحة")}: {importReport.valid} / {importReport.total}
                                {" · "}{tr("تم الاستيراد")}: {importReport.created} / {importReport.updated}</p>
                            {importReport.rows.filter((r) => r.errors.length).map((r, i) => (
                                <p key={i} className="text-xs text-[var(--danger)]" dir="ltr">
                                    {r.external_id}: {r.errors.join(", ")}
                                </p>
                            ))}
                        </div>
                    ) : null}
                </Section>
            ) : null}

            {user ? (
                <Section title={tr("أدوات البائع والبحث")} testId="scheduled-renews">
                    {scheduledRenews.length === 0 ? (
                        <p className="text-sm text-[var(--text-muted)]">{tr("لا توجد بيانات بعد")}</p>
                    ) : (
                        <ul className="text-sm text-[var(--text)] space-y-2">
                            {scheduledRenews.map((row) => (
                                <li key={row.id} className="flex flex-wrap items-center justify-between gap-2">
                                    <span>{row.title || row.id} · {row.status}
                                        {row.run_at ? ` · ${row.run_at.slice(0, 16).replace("T", " ")}` : ""}
                                        {row.error ? ` · ${row.error}` : ""}</span>
                                    {row.status === "scheduled" ? (
                                        <button type="button" className={btnCls}
                                            onClick={() => cancelScheduledRenew(row.id)}>{tr("إلغاء")}</button>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    )}
                </Section>
            ) : null}

            {user && tradeIns.length ? (
                <Section title={tr("طلبات الاستبدال")} testId="trade-ins">
                    <ul className="text-sm text-[var(--text)] space-y-1">
                        {tradeIns.map((t) => (
                            <li key={t.id}>{t.trade_in_title}: {t.estimated_difference}</li>
                        ))}
                    </ul>
                </Section>
            ) : null}

            <Section title={tr("أدوات البائع والبحث")} testId="multi-location">
                <div className="flex gap-2">
                    <input aria-label={tr("أدوات البائع والبحث")} className={inputCls} value={places}
                        placeholder={tr("ابحث عن مدينة...")} onChange={(e) => setPlaces(e.target.value)} />
                    <button type="button" className={btnCls} onClick={searchPlaces}>{tr("احسب")}</button>
                </div>
                <ul className="text-sm text-[var(--text)]">
                    {placeResults.map((i) => <li key={i.id}>{i.title}</li>)}
                </ul>
                <MyListingPicker value={listingId} onChange={setListingId} countryCode={country} />
                <div className="flex flex-wrap gap-2">
                    <button type="button" className={btnCls} onClick={loadSharePack}>QR</button>
                    <button type="button" className={btnCls} onClick={tradeIn}>{tr("طلبات الاستبدال")}</button>
                    <button type="button" className={btnCls} onClick={scheduleRenew}>{tr("معاينة")}</button>
                    <button type="button" className={btnCls} onClick={previewReply}>{tr("معاينة")}</button>
                </div>
                {sharePack ? <p className="text-sm text-[var(--text)] break-all">{sharePack.qr_payload}</p> : null}
                <div className="flex gap-2">
                    <input aria-label={tr("مجموعات مشتركة")} className={inputCls} value={entityName}
                        onChange={(e) => setEntityName(e.target.value)} />
                    <button type="button" className={btnCls} onClick={loadEntity}>{tr("معاينة")}</button>
                </div>
                {entity ? <p className="text-sm text-[var(--text)]">{entity.name}: {entity.capsule.listing_count}</p> : null}
                {collections.map((c) => (
                    <button key={c.id} type="button" className={btnCls} onClick={() => joinCollection(c.id)}>{c.title}</button>
                ))}
            </Section>
        </Wrapper>
    );
}
