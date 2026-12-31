import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Icon } from "../../components/ui";
import api from "@/lib/api";
import { tr } from "@/contexts/I18nContext";
import { useAuth } from "@/contexts/AuthContext";
import { loginUrlFor } from "@/lib/guestGate";
import { toast } from "sonner";
import {
    ratingIdOf, normRatingsPage, ratingPayload, ownRatingFor, mergeRatingItems,
} from "@/lib/sellerRatings";

// Seller ratings on the listing page — the one place with the listing
// context the backend requires (POST needs listing_id; re-rating the
// same listing edits your own row, DELETE removes it). Aggregate and
// distribution come from the backend; average stays null (shown as
// "no ratings yet") when nobody has rated, never a fake 0.

const PAGE = 20;
const errText = (e, fallback) => {
    const d = e && e.response && e.response.data && e.response.data.detail;
    return (typeof d === "string" && d.trim() ? d.slice(0, 300) : fallback);
};

function Stars({ value }) {
    return (
        <span className="inline-flex items-center gap-0.5" aria-label={`${value}/5`}>
            {[1, 2, 3, 4, 5].map((n) => (
                <Icon name="star" key={n} className={`w-3.5 h-3.5 ${n <= value
                    ? "fill-[var(--warning)] text-[var(--warning)]" : "text-[var(--text-muted)]"}`} />
            ))}
        </span>
    );
}

export default function SellerRatings({ listing }) {
    const { user } = useAuth();
    const nav = useNavigate();
    const listingId = ratingIdOf(listing && listing.id);
    const sellerId = ratingIdOf(listing && (listing.user_id
        || (listing.seller && listing.seller.id)));
    const countryCode = typeof (listing && listing.country_code) === "string"
        && /^[A-Za-z]{2}$/.test(listing.country_code)
        ? listing.country_code : "";
    const isSeller = Boolean(ratingIdOf(user && user.id))
        && ratingIdOf(user.id) === sellerId;

    const [items, setItems] = useState([]);
    const [aggregate, setAggregate] = useState(
        { count: 0, average: null, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [stars, setStars] = useState(0); // P12: no default 5 stars
    const [body, setBody] = useState("");
    const [busy, setBusy] = useState(false);
    const [moreBusy, setMoreBusy] = useState(false);
    const [hasMore, setHasMore] = useState(false);
    const seqRef = useRef(0);
    const busyRef = useRef(false);
    const own = ownRatingFor(items, user && user.id, listingId);

    const load = useCallback(async (offset = 0) => {
        if (!sellerId) { setLoading(false); return; }
        const seq = ++seqRef.current;
        setError("");
        try {
            const { data } = await api.get(
                `/sellers/${encodeURIComponent(sellerId)}/ratings`, {
                    params: { limit: PAGE, offset,
                        ...(countryCode ? { country_code: countryCode } : {}) },
                });
            if (seq !== seqRef.current) return;
            const page = normRatingsPage(data);
            setAggregate(page.aggregate);
            setHasMore(page.has_more);
            setItems((prev) => (offset
                ? mergeRatingItems(prev, page.items) : page.items));
        } catch (e) {
            if (seq === seqRef.current) {
                setError(errText(e, tr("تعذر تنفيذ الإجراء")));
            }
        } finally {
            if (seq === seqRef.current) {
                setLoading(false);
                setMoreBusy(false);
            }
        }
    }, [sellerId, countryCode]);

    useEffect(() => {
        setItems([]); setLoading(true); setError("");
        setStars(0); setBody("");
    }, [sellerId, listingId]);
    useEffect(() => { load(); }, [load]);

    // Prefill the form from your existing rating for this listing so
    // re-submitting edits it instead of looking like a second rating.
    const ownId = own ? own.id : null;
    useEffect(() => {
        if (own) { setStars(own.stars); setBody(own.body); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ownId]);

    if (!sellerId || !listingId) return null;

    const submit = async () => {
        const payload = ratingPayload({ listingId, stars, body });
        if (!payload || busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        try {
            await api.post(`/sellers/${encodeURIComponent(sellerId)}/ratings`,
                payload,
                { params: countryCode ? { country_code: countryCode } : {} });
            toast.success(tr("شكراً لك!"));
            await load();
        } catch (e) {
            toast.error(errText(e, tr("تعذر تنفيذ الإجراء")));
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    };

    const removeOwn = async () => {
        if (!own || busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        try {
            await api.delete(`/seller-ratings/${encodeURIComponent(own.id)}`);
            setStars(0); setBody("");
            await load();
        } catch (e) {
            toast.error(errText(e, tr("تعذر تنفيذ الإجراء")));
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    };

    const isStaff = user?.role === "admin" || user?.role === "moderator";
    const moderate = async (rating, decision) => {
        const rid = ratingIdOf(rating?.id);
        if (!rid || busyRef.current) return;
        busyRef.current = true; setBusy(true);
        try {
            await api.post(`/seller-ratings/${encodeURIComponent(rid)}/moderate`, { decision });
            await load();
        } catch (e) {
            toast.error(errText(e, tr("تعذر تنفيذ الإجراء")));
        } finally { busyRef.current = false; setBusy(false); }
    };

    const loadMore = () => {
        if (moreBusy) return;
        setMoreBusy(true);
        load(items.length);
    };

    return (
        <div id="seller-ratings" data-testid="seller-ratings"
            className="bg-[var(--surface)] rounded-3xl p-4 sm:p-6 border border-[var(--border)]">
            <div className="flex items-center justify-between mb-4">
                <h2 className="font-arabic font-bold text-lg text-[var(--text)] flex items-center gap-2">
                    <Icon name="star" className="w-4 h-4 fill-[var(--warning)] text-[var(--warning)]" />
                    {tr("التقييمات")}
                </h2>
                {aggregate.average !== null && (
                    <span className="text-sm font-latin font-bold text-[var(--text)]">
                        {aggregate.average} ({aggregate.count})
                    </span>
                )}
            </div>

            {aggregate.count > 0 && (
                <div className="mb-4 space-y-1" data-testid="seller-ratings-distribution">
                    {[5, 4, 3, 2, 1].map((star) => (
                        <div key={star} className="flex items-center gap-2 text-xs font-latin text-[var(--text-muted)]">
                            <span className="w-3">{star}</span>
                            <div className="flex-1 h-2 rounded-full bg-[var(--surface-elevated)] overflow-hidden">
                                <div className="h-full bg-[var(--warning)]"
                                    style={{ width: `${Math.round(
                                        (aggregate.distribution[star]
                                            / aggregate.count) * 100)}%` }} />
                            </div>
                            <span className="w-8">{aggregate.distribution[star]}</span>
                        </div>
                    ))}
                </div>
            )}

            {!isSeller && (user ? (
                <div className="space-y-2 mb-4">
                    <p className="font-arabic font-bold text-sm text-[var(--text)]">
                        {tr("قيّم البائع")}
                    </p>
                    <div className="flex gap-1" role="radiogroup"
                        aria-label={tr("قيّم البائع")}>
                        {[1, 2, 3, 4, 5].map((n) => (
                            <button key={n} type="button" role="radio"
                                aria-checked={stars === n}
                                aria-label={`${n}/5`}
                                data-testid={`seller-rate-star-${n}`}
                                onClick={() => setStars(n)}
                                className="min-w-[48px] min-h-[48px] inline-flex items-center justify-center">
                                <Icon name="star" className={`w-7 h-7 ${n <= stars
                                    ? "fill-[var(--warning)] text-[var(--warning)]"
                                    : "text-[var(--text-muted)]"}`} />
                            </button>
                        ))}
                    </div>
                    <textarea value={body} maxLength={1000}
                        onChange={(e) => setBody(e.target.value.slice(0, 1000))}
                        placeholder={tr("اكتب تعليقك (اختياري)")}
                        aria-label={tr("اكتب تعليقك (اختياري)")}
                        data-testid="seller-rating-body"
                        className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2.5 text-sm font-arabic-body text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                    <div className="flex flex-wrap gap-2">
                        <button type="button" disabled={busy || stars < 1} onClick={submit}
                            data-testid="seller-rating-submit"
                            className="rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2 min-h-[48px] font-arabic font-bold text-sm disabled:opacity-50">
                            {busy ? tr("جاري التحميل...") : tr("إرسال")}
                        </button>
                        {own && (
                            <button type="button" disabled={busy}
                                onClick={removeOwn}
                                data-testid="seller-rating-delete"
                                className="rounded-xl bg-[var(--surface-elevated)] text-[var(--danger)] px-4 py-2 min-h-[48px] font-arabic font-bold text-sm disabled:opacity-50 inline-flex items-center gap-1">
                                <Icon name="trash" className="w-3.5 h-3.5" /> {tr("حذف")}
                            </button>
                        )}
                    </div>
                </div>
            ) : (
                <button type="button" onClick={() => nav(loginUrlFor(listingId ? `/listing/${listingId}?resume=comment#comments` : "/"))}
                    className="w-full mb-4 rounded-xl py-2.5 min-h-[48px] bg-[var(--surface-elevated)] text-[var(--primary-text)] font-arabic font-bold text-sm">
                    {tr("سجل الدخول لكتابة تعليق")}
                </button>
            ))}

            {error ? (
                <div className="text-xs text-[var(--danger)] font-arabic-body flex justify-between gap-2">
                    <span>{error}</span>
                    <button type="button" onClick={() => load()}
                        className="underline font-bold min-h-[48px] px-2">
                        {tr("إعادة المحاولة")}
                    </button>
                </div>
            ) : loading ? null : items.length === 0 ? (
                <p className="text-sm text-[var(--text-muted)] font-arabic-body">
                    {tr("لا توجد تقييمات بعد")}
                </p>
            ) : (
                <div className="space-y-3">
                    {items.map((r) => (
                        <div key={r.id}
                            className="rounded-2xl bg-[var(--surface-elevated)] p-3">
                            <div className="flex items-center gap-2 text-xs text-[var(--text-muted)] font-arabic">
                                <span className="font-bold text-[var(--text)]">
                                    {r.buyer.display_name || tr("مستخدم")}
                                </span>
                                <Stars value={r.stars} />
                                {r.created_at && (
                                    <span className="font-latin">
                                        {new Date(r.created_at).toLocaleDateString()}
                                        {r.edited ? ` · ${tr("معدّل")}` : ""}
                                    </span>
                                )}
                            </div>
                            {r.body && (
                                <p className="mt-1 text-sm text-[var(--text)] font-arabic-body">
                                    {r.body}
                                </p>
                            )}
                            {isStaff && (
                                <div className="mt-2 flex gap-2">
                                    <button type="button" disabled={busy} onClick={() => moderate(r, "hide")}
                                        className="min-h-[48px] px-2 text-xs font-arabic font-bold text-[var(--text-muted)] hover:text-[var(--danger)]">
                                        {tr("إخفاء")}
                                    </button>
                                    <button type="button" disabled={busy} onClick={() => moderate(r, "restore")}
                                        className="min-h-[48px] px-2 text-xs font-arabic font-bold text-[var(--text-muted)] hover:text-[var(--primary-text)]">
                                        {tr("إظهار")}
                                    </button>
                                </div>
                            )}
                        </div>
                    ))}
                    {hasMore && (
                        <button type="button" onClick={loadMore}
                            disabled={moreBusy}
                            data-testid="seller-ratings-more"
                            className="w-full rounded-xl py-2.5 min-h-[48px] bg-[var(--surface)] text-[var(--primary-text)] font-arabic font-bold text-sm disabled:opacity-50">
                            {moreBusy ? tr("جاري التحميل...") : tr("عرض المزيد")}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
