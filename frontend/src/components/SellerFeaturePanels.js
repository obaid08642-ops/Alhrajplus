import { useCallback, useEffect, useState } from "react";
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

const muted = "text-sm font-arabic-body text-[var(--text-muted)]";
const rowCls = "flex flex-wrap items-center gap-2 text-sm font-arabic-body text-[var(--text)] border-b border-[var(--border)] pb-2";

export default function SellerFeaturePanels({ country, userId }) {
    const [drops, setDrops] = useState(null);
    const [shares, setShares] = useState(null);
    const [listingId, setListingId] = useState("");
    const [offers, setOffers] = useState(null);
    const [profile, setProfile] = useState(null);
    const [error, setError] = useState("");

    const loadShares = useCallback(() => {
        api.get("/chat/location-share")
            .then(({ data }) => setShares(Array.isArray(data) ? data : []))
            .catch(() => setShares([]));
    }, []);

    useEffect(() => {
        let alive = true;
        api.get("/users/me/price-drop-schedules",
            { params: { country_code: country } })
            .then(({ data }) => { if (alive) setDrops(data.items || []); })
            .catch(() => { if (alive) setDrops([]); });
        loadShares();
        return () => { alive = false; };
    }, [country, loadShares]);

    useEffect(() => {
        if (!listingId) { setOffers(null); setProfile(null); return; }
        let alive = true;
        setError("");
        api.get(`/listings/${listingId}/offers`,
            { params: { country_code: country } })
            .then(({ data }) => { if (alive) setOffers(Array.isArray(data) ? data : []); })
            .catch((e) => {
                if (!alive) return;
                setOffers([]);
                setError(formatApiError(e.response?.data?.detail) || tr("تعذر تحميل البيانات"));
            });
        api.get(`/listings/${listingId}/discovery-profile`)
            .then(({ data }) => { if (alive) setProfile(data); })
            .catch(() => { if (alive) setProfile(null); });
        return () => { alive = false; };
    }, [listingId, country]);

    const stopShare = async (id) => {
        try {
            await api.post(`/chat/location-share/${id}/stop`);
            loadShares();
        } catch (e) {
            setError(formatApiError(e.response?.data?.detail) || tr("حدث خطأ"));
        }
    };

    return (
        <div className="space-y-5">
            {error && <div role="alert" className="text-sm text-red-600 font-arabic-body">{error}</div>}

            <Panel title={tr("جدولة تخفيض السعر تلقائيًا")} testId="dashboard-price-drops">
                {drops === null ? <p className={muted}>{tr("جاري التحميل...")}</p>
                    : drops.length === 0 ? <p className={muted}>{tr("لا جدولة تخفيض نشطة أو متوقفة")}</p>
                    : drops.map((d) => (
                        <div key={d.id} className={rowCls}>
                            <Link to={`/listing/${d.listing_id}`}
                                className="font-bold text-[var(--primary)] hover:underline">
                                {tr("إعلان")}
                            </Link>
                            <span>{d.pct}% · {d.interval_days} {tr("يوم")}</span>
                            <span>{tr("الحالة")}: {d.status}</span>
                            {d.next_drop_at && (
                                <span>{tr("التخفيض القادم")}: {String(d.next_drop_at).slice(0, 10)}</span>
                            )}
                        </div>
                    ))}
            </Panel>

            <Panel title={tr("عروض إعلان محدد")} testId="dashboard-listing-offers">
                <MyListingPicker value={listingId} onChange={setListingId}
                    countryCode={country} />
                {listingId && offers === null && <p className={muted}>{tr("جاري التحميل...")}</p>}
                {listingId && offers?.length === 0 && (
                    <p className={muted}>{tr("لا عروض على هذا الإعلان بعد")}</p>
                )}
                {(offers || []).map((o) => (
                    <div key={o.id} className={rowCls}>
                        <span className="font-black">{Number(o.amount || 0).toLocaleString()}</span>
                        <span>{tr("الحالة")}: {o.status}</span>
                        {o.message && <span className="text-[var(--text-muted)]">{o.message}</span>}
                        {o.created_at && <span>{String(o.created_at).slice(0, 10)}</span>}
                    </div>
                ))}
                {profile && (
                    <div data-testid="dashboard-discovery-profile" className="space-y-2">
                        <p className="font-arabic font-bold text-sm text-[var(--text)]">
                            {tr("جاهزية الظهور والاكتشاف")} · {tr("درجة الجاهزية")}: {profile.quality_score}/100
                        </p>
                        {(profile.missing || []).length > 0 && (
                            <p className={muted}>
                                {tr("نقاط تحتاج تحسينًا")}:{" "}
                                <span dir="ltr">{profile.missing.join(", ")}</span>
                            </p>
                        )}
                        {(profile.keywords || []).length > 0 && (
                            <p className={muted}>{profile.keywords.join(" · ")}</p>
                        )}
                    </div>
                )}
            </Panel>

            <Panel title={tr("مشاركة الموقع (بعد إتمام الصفقة)")} testId="dashboard-location-shares">
                {shares === null ? <p className={muted}>{tr("جاري التحميل...")}</p>
                    : shares.length === 0 ? <p className={muted}>{tr("لا مشاركات موقع")}</p>
                    : shares.map((sh) => (
                        <div key={sh.id} className={rowCls}>
                            <span>{sh.active ? tr("مشاركة نشطة") : tr("انتهت المشاركة")}</span>
                            {sh.expires_at && <span>{String(sh.expires_at).slice(0, 16).replace("T", " ")}</span>}
                            {sh.active && sh.sender_id === userId && (
                                <button type="button" onClick={() => stopShare(sh.id)}
                                    data-testid={`stop-share-${sh.id}`}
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
