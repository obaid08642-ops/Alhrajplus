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
const safeRows = (v) => (Array.isArray(v) ? v.filter(isRecord) : []);
const safeText = (v) => (typeof v === "string" ? v
    : (typeof v === "number" && Number.isFinite(v) ? String(v) : ""));
const safeId = (v) => ((typeof v === "string" && v.trim())
    || (typeof v === "number" && Number.isFinite(v)) ? String(v) : "");
const safeAmount = (v) => {
    const n = (typeof v === "number" || typeof v === "string") ? Number(v) : NaN;
    return Number.isFinite(n) ? n : 0;
};
const safeList = (v) => (Array.isArray(v)
    ? v.map(safeText).filter(Boolean)
    : (safeText(v) ? [safeText(v)] : []));
const safeDate = (v, n) => safeText(v).slice(0, n);
const safeScore = (v) => (typeof v === "number" && Number.isFinite(v) ? v
    : (typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null));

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
    const safeCountry = (typeof country === "string" && country.trim()) ? country : "";
    const safeListingId = safeId(listingId);

    const loadShares = useCallback(() => {
        api.get("/chat/location-share")
            .then(({ data }) => { if (mountedRef.current) setShares(safeRows(data)); })
            .catch(() => { if (mountedRef.current) setShares([]); });
    }, []);

    useEffect(() => {
        let alive = true;
        setDrops(null);
        api.get("/users/me/price-drop-schedules",
            { params: { country_code: safeCountry || undefined } })
            .then(({ data }) => { if (alive) setDrops(safeRows(isRecord(data) ? data.items : null)); })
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
        api.get(`/listings/${encodeURIComponent(safeListingId)}/offers`,
            { params: { country_code: safeCountry || undefined } })
            .then(({ data }) => { if (alive) setOffers(safeRows(data)); })
            .catch((e) => {
                if (!alive) return;
                setOffers([]);
                setError(safeText(formatApiError(e.response?.data?.detail)) || tr("تعذر تحميل البيانات"));
            });
        api.get(`/listings/${encodeURIComponent(safeListingId)}/discovery-profile`)
            .then(({ data }) => { if (alive) setProfile(isRecord(data) ? data : null); })
            .catch(() => { if (alive) setProfile(null); });
        return () => { alive = false; };
    }, [safeListingId, safeCountry]);

    const stopShare = async (id) => {
        const shareId = safeId(id);
        if (!shareId) return;
        try {
            await api.post(`/chat/location-share/${encodeURIComponent(shareId)}/stop`);
            loadShares();
        } catch (e) {
            if (mountedRef.current) {
                setError(safeText(formatApiError(e.response?.data?.detail)) || tr("حدث خطأ"));
            }
        }
    };

    const profileMissing = profile ? safeList(profile.missing) : [];
    const profileKeywords = profile ? safeList(profile.keywords) : [];
    const profileScore = profile ? safeScore(profile.quality_score) : null;

    return (
        <div className="space-y-5">
            {error && <div role="alert" className="text-sm text-red-600 font-arabic-body">{error}</div>}

            <Panel title={tr("جدولة تخفيض السعر تلقائيًا")} testId="dashboard-price-drops">
                {drops === null ? <p className={muted}>{tr("جاري التحميل...")}</p>
                    : drops.length === 0 ? <p className={muted}>{tr("لا جدولة تخفيض نشطة أو متوقفة")}</p>
                    : drops.map((d, i) => (
                        <div key={safeId(d.id) || i} className={rowCls}>
                            {safeId(d.listing_id) ? (
                                <Link to={`/listing/${encodeURIComponent(safeId(d.listing_id))}`}
                                    className="font-bold text-[var(--primary)] hover:underline">
                                    {tr("إعلان")}
                                </Link>
                            ) : (
                                <span className="font-bold">{tr("إعلان")}</span>
                            )}
                            <span>{safeText(d.pct)}% · {safeText(d.interval_days)} {tr("يوم")}</span>
                            <span>{tr("الحالة")}: {safeText(d.status)}</span>
                            {safeDate(d.next_drop_at, 10) && (
                                <span>{tr("التخفيض القادم")}: {safeDate(d.next_drop_at, 10)}</span>
                            )}
                        </div>
                    ))}
            </Panel>

            <Panel title={tr("عروض إعلان محدد")} testId="dashboard-listing-offers">
                <MyListingPicker value={listingId} onChange={setListingId}
                    countryCode={safeCountry} />
                {safeListingId && offers === null && <p className={muted}>{tr("جاري التحميل...")}</p>}
                {safeListingId && offers?.length === 0 && (
                    <p className={muted}>{tr("لا عروض على هذا الإعلان بعد")}</p>
                )}
                {(offers || []).map((o, i) => (
                    <div key={safeId(o.id) || i} className={rowCls}>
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
                        <div key={safeId(sh.id) || i} className={rowCls}>
                            <span>{sh.active ? tr("مشاركة نشطة") : tr("انتهت المشاركة")}</span>
                            {safeDate(sh.expires_at, 16) && <span>{safeDate(sh.expires_at, 16).replace("T", " ")}</span>}
                            {sh.active && sh.sender_id === userId && safeId(sh.id) && (
                                <button type="button" onClick={() => stopShare(sh.id)}
                                    data-testid={`stop-share-${safeId(sh.id)}`}
                                    className="rounded-xl border border-red-300 text-red-600 px-3 py-1 text-xs font-bold min-h-11">
                                    {tr("إيقاف المشاركة")}
                                </button>
                            )}
                        </div>
                    ))}
            </Panel>
        </div>
    );
}
