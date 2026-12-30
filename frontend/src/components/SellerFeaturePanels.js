import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import api, { formatApiError } from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import MyListingPicker from "@/components/MyListingPicker";

// Phase1 feature audit: surfaces for backend features that had no UI —
// price-drop schedule list, per-listing offers, discovery profile and
// my location shares. Mounted on the seller dashboard (web + mobile
// mirror). Country isolation is server-enforced on every read.

function Panel({ title, testId, children }) {
    return (
        <section data-testid={testId}
            className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-3">
            <h2 className="font-arabic font-black text-base text-[var(--text)]">{title}</h2>
            {children}
        </section>
    );
}

// API payloads are not trusted shape-wise: a null body, a non-array
// items field, null rows, or object-valued status/message/score fields
// crashed this dashboard panel (data.items on null, .map/.join on a
// string/object, React rendering an object child), and a malformed
// listing/share id produced /listing/[object Object] links. Healthy
// payloads pass through unchanged; malformed pieces degrade to empty.
const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const safeRows = (v) => (Array.isArray(v) ? v.slice(0, 500).filter(isRecord).slice(0, 100) : []);
const safeText = (v, max = 500) => (typeof v === "string"
    ? v.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "").slice(0, max)
    : (typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, max) : ""));
const safeId = (v) => {
    if (typeof v === "number") {
        return Number.isSafeInteger(v) && v >= 0 ? String(v) : "";
    }
    if (typeof v !== "string") return "";
    const s = v.trim();
    return s && s.length <= 128 && !/[\s\u0000-\u001f\u007f]/.test(s) ? s : "";
};
const safeAmount = (v) => {
    const n = (typeof v === "number" || (typeof v === "string" && v.trim())) ? Number(v) : NaN;
    return Number.isFinite(n) && n >= 0 && n <= 1e15 ? n : 0;
};
const safePct = (v) => Math.min(100, safeAmount(v));
const safeDays = (v) => Math.min(3650, Math.floor(safeAmount(v)));
const safeList = (v) => {
    const rows = Array.isArray(v) ? v.slice(0, 200) : (safeText(v) ? [v] : []);
    const out = []; const seen = new Set();
    for (const row of rows) {
        const s = safeText(row, 120);
        if (!s || seen.has(s)) continue;
        seen.add(s); out.push(s);
        if (out.length >= 50) break;
    }
    return out;
};
const safeDate = (v, n) => safeText(v, 64).slice(0, n);
const safeScore = (v) => {
    const n = (typeof v === "number" || (typeof v === "string" && v.trim())) ? Number(v) : NaN;
    return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : null;
};
const safeCountryCode = (v) => {
    const s = typeof v === "string" ? v.trim().toUpperCase() : "";
    return /^[A-Z]{2}$/.test(s) ? s : "";
};
const safeErrorText = (detail) => {
    try { return safeText(formatApiError(detail), 300); } catch (_) { return ""; }
};
const apiGet = (url, config) => {
    try { return Promise.resolve(api.get(url, config)); }
    catch (err) { return Promise.reject(err); }
};

const muted = "text-sm font-arabic-body text-[var(--text-muted)]";
const rowCls = "flex flex-wrap items-center gap-2 text-sm font-arabic-body text-[var(--text)] border-b border-[var(--border)] pb-2";

export default function SellerFeaturePanels({ country, userId }) {
    const [drops, setDrops] = useState(null);
    const [shares, setShares] = useState(null);
    const [listingId, setListingId] = useState("");
    const [offers, setOffers] = useState(null);
    const [profile, setProfile] = useState(null);
    const [error, setError] = useState("");
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
    const safeCountry = safeCountryCode(country);
    const safeListingId = safeId(listingId);

    const loadShares = useCallback(() => {
        apiGet("/chat/location-share")
            .then((res) => { if (mountedRef.current) setShares(safeRows(res?.data)); })
            .catch(() => { if (mountedRef.current) setShares([]); });
    }, []);

    useEffect(() => {
        let alive = true;
        setDrops(null);
        apiGet("/users/me/price-drop-schedules",
            { params: { country_code: safeCountry || undefined } })
            .then((res) => { if (alive) setDrops(safeRows(isRecord(res?.data) ? res.data.items : null)); })
            .catch(() => { if (alive) setDrops([]); });
        loadShares();
        return () => { alive = false; };
    }, [safeCountry, loadShares]);

    useEffect(() => {
        if (!safeListingId) { setOffers(null); setProfile(null); return; }
        let alive = true;
        setError("");
        // Reset first: the previous listing's offers/profile must not
        // stay on screen under the newly picked listing while loading.
        setOffers(null);
        setProfile(null);
        apiGet(`/listings/${encodeURIComponent(safeListingId)}/offers`,
            { params: { country_code: safeCountry || undefined } })
            .then((res) => { if (alive) setOffers(safeRows(res?.data)); })
            .catch((e) => {
                if (!alive) return;
                setOffers([]);
                setError(safeErrorText(e?.response?.data?.detail) || tr("تعذر تحميل البيانات"));
            });
        apiGet(`/listings/${encodeURIComponent(safeListingId)}/discovery-profile`)
            .then((res) => { if (alive) setProfile(isRecord(res?.data) ? res.data : null); })
            .catch(() => { if (alive) setProfile(null); });
        return () => { alive = false; };
    }, [safeListingId, safeCountry]);

    const stoppingRef = useRef(new Set());
    const stopShare = async (id) => {
        const shareId = safeId(id);
        if (!shareId || stoppingRef.current.has(shareId)) return;
        stoppingRef.current.add(shareId);
        try {
            let pending;
            try { pending = api.post(`/chat/location-share/${encodeURIComponent(shareId)}/stop`); }
            catch (err) { pending = Promise.reject(err); }
            await pending;
            if (mountedRef.current) loadShares();
        } catch (e) {
            if (mountedRef.current) {
                setError(safeErrorText(e?.response?.data?.detail) || tr("حدث خطأ"));
            }
        } finally {
            stoppingRef.current.delete(shareId);
        }
    };

    const profileMissing = profile ? safeList(profile.missing) : [];
    const profileKeywords = profile ? safeList(profile.keywords) : [];
    const profileScore = profile ? safeScore(profile.quality_score) : null;

    return (
        <div className="space-y-5">
            {error && <div role="alert" className="text-sm text-[var(--danger)] font-arabic-body">{error}</div>}

            <Panel title={tr("جدولة تخفيض السعر تلقائيًا")} testId="dashboard-price-drops">
                {drops === null ? <p className={muted}>{tr("جاري التحميل...")}</p>
                    : drops.length === 0 ? <p className={muted}>{tr("لا جدولة تخفيض نشطة أو متوقفة")}</p>
                    : drops.map((d, i) => (
                        <div key={`${safeId(d.id) || "drop"}-${i}`} className={rowCls}>
                            {safeId(d.listing_id) ? (
                                <Link to={`/listing/${encodeURIComponent(safeId(d.listing_id))}`}
                                    className="inline-flex min-h-12 items-center font-bold text-[var(--primary-text)] hover:underline">
                                    {tr("إعلان")}
                                </Link>
                            ) : (
                                <span className="font-bold">{tr("إعلان")}</span>
                            )}
                            <span>{safePct(d.pct)}% · {safeDays(d.interval_days)} {tr("يوم")}</span>
                            <span>{tr("الحالة")}: {safeText(d.status)}</span>
                            {safeDate(d.next_drop_at, 10) && (
                                <span>{tr("التخفيض القادم")}: {safeDate(d.next_drop_at, 10)}</span>
                            )}
                        </div>
                    ))}
            </Panel>

            <Panel title={tr("عروض إعلان محدد")} testId="dashboard-listing-offers">
                <MyListingPicker value={listingId} onChange={(v) => setListingId(safeId(v))}
                    countryCode={safeCountry} />
                {safeListingId && offers === null && <p className={muted}>{tr("جاري التحميل...")}</p>}
                {safeListingId && offers?.length === 0 && (
                    <p className={muted}>{tr("لا عروض على هذا الإعلان بعد")}</p>
                )}
                {(offers || []).map((o, i) => (
                    <div key={`${safeId(o.id) || "offer"}-${i}`} className={rowCls}>
                        <span className="font-black">{safeAmount(o.amount).toLocaleString()}</span>
                        <span>{tr("الحالة")}: {safeText(o.status)}</span>
                        {safeText(o.message) && <span className="text-[var(--text-muted)]">{safeText(o.message)}</span>}
                        {safeDate(o.created_at, 10) && <span>{safeDate(o.created_at, 10)}</span>}
                    </div>
                ))}
                {profile && (
                    <div data-testid="dashboard-discovery-profile" className="space-y-2">
                        <p className="font-arabic font-bold text-sm text-[var(--text)]">
                            {tr("جاهزية الظهور والاكتشاف")}
                            {profileScore !== null && <> · {tr("درجة الجاهزية")}: {profileScore}/100</>}
                        </p>
                        {profileMissing.length > 0 && (
                            <p className={muted}>
                                {tr("نقاط تحتاج تحسينًا")}:{" "}
                                <span dir="ltr">{profileMissing.join(", ")}</span>
                            </p>
                        )}
                        {profileKeywords.length > 0 && (
                            <p className={muted}>{profileKeywords.join(" · ")}</p>
                        )}
                    </div>
                )}
            </Panel>

            <Panel title={tr("مشاركة الموقع (بعد إتمام الصفقة)")} testId="dashboard-location-shares">
                {shares === null ? <p className={muted}>{tr("جاري التحميل...")}</p>
                    : shares.length === 0 ? <p className={muted}>{tr("لا مشاركات موقع")}</p>
                    : shares.map((sh, i) => (
                        <div key={`${safeId(sh.id) || "share"}-${i}`} className={rowCls}>
                            <span>{sh.active ? tr("مشاركة نشطة") : tr("انتهت المشاركة")}</span>
                            {safeDate(sh.expires_at, 16) && <span>{safeDate(sh.expires_at, 16).replace("T", " ")}</span>}
                            {sh.active && safeId(sh.sender_id) && safeId(sh.sender_id) === safeId(userId) && safeId(sh.id) && (
                                <button type="button" onClick={() => stopShare(sh.id)}
                                    data-testid={`stop-share-${safeId(sh.id)}`}
                                    className="min-h-12 rounded-xl border border-[var(--danger)] px-4 py-2 text-xs font-bold text-[var(--danger)]">
                                    {tr("إيقاف المشاركة")}
                                </button>
                            )}
                        </div>
                    ))}
            </Panel>
        </div>
    );
}
