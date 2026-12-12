import { useCallback, useEffect, useState } from "react";
import api, { formatApiError } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useCountry } from "@/contexts/CountryContext";
import { tr } from "@/contexts/I18nContext";

// Reaudit 2026-12-12 gaps hub: bulk dealer import, illustrative
// finance calculator, price trends, seller analytics, auto-reply,
// bundle preset, showcase/scheduled renew, shared collections,
// trade-ins. Owner model: no payments/escrow, coins earn-only,
// every derived number labelled.

function Section({ title, children, testId }) {
    const searchPlaces = async () => {
        setError("");
        try {
            const r = await api.get("/search/multi-location", { params: { locations: places, country_code: country } });
            setPlaceResults(r.data.items || []);
        } catch (e) { fail(e); }
    };
    const loadSharePack = async () => {
        setError("");
        try {
            const r = await api.get(`/listings/${listingId}/share-pack`, { params: { country_code: country } });
            setSharePack(r.data);
        } catch (e) { fail(e); }
    };
    const tradeIn = async () => {
        setError("");
        try {
            await api.post(`/listings/${listingId}/trade-in`, {
                trade_in_value: 0, trade_in_title: tr("طلبات الاستبدال"), country_code: country,
            });
            setNotice(tr("طلبات الاستبدال"));
        } catch (e) { fail(e); }
    };
    const showcase = async () => {
        setError("");
        try {
            await api.post("/seller/showcase", {
                listing_ids: [listingId],
                idempotency_key: `showcase-${listingId}-${Date.now()}`,
            });
            setNotice(tr("أدوات البائع والبحث"));
        } catch (e) { fail(e); }
    };
    const scheduleRenew = async () => {
        setError("");
        try {
            await api.post("/seller/scheduled-renew", {
                listing_id: listingId,
                run_at: new Date(Date.now() + 86400000).toISOString(),
            });
            setNotice(tr("أدوات البائع والبحث"));
        } catch (e) { fail(e); }
    };
    const previewReply = async () => {
        setError("");
        try {
            const r = await api.post("/seller/auto-reply/preview", autoReply);
            setNotice(r.data.preview || "");
        } catch (e) { fail(e); }
    };
    const joinCollection = async (id) => {
        setError("");
        try {
            await api.post(`/collections/${id}/join`, {});
            await api.post(`/collections/${id}/items`, { listing_id: listingId });
            load();
        } catch (e) { fail(e); }
    };
    const loadEntity = async () => {
        setError("");
        try {
            const slug = entityName.trim().replace(/\s+/g, "-");
            const kind = "compound";
            const r = await api.get(`/entities/${kind}/${slug}`, { params: { country_code: country } });
            setEntity(r.data);
            const preset = user ? await api.get(`/sellers/${user.id}/bundle-preset`, { params: { country_code: country } }).catch(() => null) : null;
            if (preset?.data?.tiers) setTiers({ 2: preset.data.tiers["2"] || "", 3: preset.data.tiers["3"] || "", 5: preset.data.tiers["5"] || "" });
        } catch (e) { fail(e); }
    };

    return (
        <section data-testid={testId} className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-3">
            <h2 className="font-arabic font-black text-base text-[var(--text)]">{title}</h2>
            {children}
        </section>
    );
}

const inputCls = "w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)]";
const btnCls = "rounded-xl bg-[var(--primary)] text-white px-4 py-2 text-sm font-bold disabled:opacity-50";

export default function ReauditGapsPage() {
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
    const [tradeIns, setTradeIns] = useState([]);
    const [places, setPlaces] = useState("");
    const [placeResults, setPlaceResults] = useState([]);
    const [listingId, setListingId] = useState("");
    const [sharePack, setSharePack] = useState(null);
    const [entityName, setEntityName] = useState("");
    const [entity, setEntity] = useState(null);

    const fail = (e) => setError(formatApiError(e.response?.data?.detail) || tr("تعذر تنفيذ الإجراء"));

    const load = useCallback(async () => {
        try {
            const [t, a, ar, col, ti] = await Promise.all([
                api.get("/market/price-trend", { params: { country_code: country, months: 12 } }).catch(() => null),
                user ? api.get("/seller/analytics", { params: { days: 30 } }).catch(() => null) : null,
                user ? api.get("/seller/auto-reply").catch(() => null) : null,
                user ? api.get("/collections/mine").catch(() => null) : null,
                user ? api.get("/seller/trade-ins").catch(() => null) : null,
            ]);
            if (t) setTrend(t.data);
            if (a) setAnalytics(a.data);
            if (ar) setAutoReply({ enabled: !!ar.data.enabled, template: ar.data.template || "" });
            if (col) setCollections(col.data.items || []);
            if (ti) setTradeIns(ti.data.items || []);
        } catch (e) { fail(e); }
    }, [country, user]);
    useEffect(() => { load(); }, [load]);

    const bulkPreview = async () => {
        setError(""); setNotice("");
        try {
            const r = await api.post("/seller/bulk-import/preview", { csv_text: csv, country_code: country });
            setPreview(r.data);
        } catch (e) { fail(e); }
    };
    const bulkCommit = async () => {
        setError("");
        try {
            const r = await api.post("/seller/bulk-import/commit", { csv_text: csv, country_code: country });
            setNotice(`${tr("تم الاستيراد")}: ${r.data.created} / ${r.data.updated} / ${r.data.deleted}`);
            setPreview(null);
        } catch (e) { fail(e); }
    };
    const runCalc = async () => {
        setError("");
        try {
            const r = await api.post("/tools/finance-calculator", {
                price: Number(calc.price), down_payment: Number(calc.down_payment || 0),
                months: Number(calc.months), annual_rate_pct: Number(calc.annual_rate_pct || 0),
                fees: Number(calc.fees || 0),
            });
            setCalcOut(r.data);
        } catch (e) { fail(e); }
    };
    const saveAutoReply = async () => {
        setError("");
        try {
            await api.put("/seller/auto-reply", autoReply);
            setNotice(tr("تم حفظ الرد الآلي"));
        } catch (e) { fail(e); }
    };
    const saveTiers = async () => {
        setError("");
        const body = {};
        Object.entries(tiers).forEach(([k, v]) => { if (v !== "") body[k] = Number(v); });
        try {
            await api.put("/seller/bundle-preset", { tiers: body, country_code: country });
            setNotice(tr("تم حفظ خصم الحزمة"));
        } catch (e) { fail(e); }
    };
    const createCollection = async () => {
        setError("");
        try {
            await api.post("/collections", { title: collectionTitle, listing_ids: [], country_code: country });
            setCollectionTitle(""); load();
        } catch (e) { fail(e); }
    };

    return (
        <main className="max-w-3xl mx-auto px-3 sm:px-6 py-5 pb-24 space-y-4">
            <h1 className="font-arabic font-black text-xl text-[var(--text)]">{tr("أدوات البائع والبحث")}</h1>
            {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
            {notice ? <p className="text-sm text-green-700">{notice}</p> : null}

            {user ? (
                <Section title={tr("استيراد إعلانات جماعي للمعارض")} testId="bulk-import">
                    <p className="text-xs text-[var(--text-muted)]">{tr("الصق CSV بعناوين: external_id,title,description,price,category,city — المعاينة قبل النشر، وكل صف يمر ببوابات الإشراف")}</p>
                    <textarea aria-label={tr("استيراد إعلانات جماعي للمعارض")} className={inputCls} rows={6} value={csv} onChange={(e) => setCsv(e.target.value)} dir="ltr" />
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
                    <ul className="text-sm text-[var(--text)]">
                        {collections.map((c) => <li key={c.id}>{c.title} ({(c.listings || []).length})</li>)}
                    </ul>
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
                <div className="flex gap-2">
                    <input aria-label="listing" className={inputCls} value={listingId}
                        placeholder="listing_id" onChange={(e) => setListingId(e.target.value)} />
                    <button type="button" className={btnCls} onClick={loadSharePack}>QR</button>
                    <button type="button" className={btnCls} onClick={tradeIn}>{tr("طلبات الاستبدال")}</button>
                    <button type="button" className={btnCls} onClick={showcase}>Showcase</button>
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
        </main>
    );
}
