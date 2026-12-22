import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Bookmark, Heart, List, RefreshCw, Search, Tag, Users, BellRing, Trash2, Check, X, RotateCcw, ExternalLink, Eye, EyeOff } from "lucide-react";
import api from "@/lib/api";
import { useI18n } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import ListingCard from "@/components/listings/ListingCard";
import { MuteButton } from "@/components/listings/HideMuteButtons";
import TrustBadge, { TRUST_TIER_LABELS, TRUST_CRITERION_LABELS } from "@/components/listings/TrustBadge";
import { AppealBlock, QualitySummary, ReconfirmPrompt } from "@/components/seller/SellerOpsBits";
import { confirmDialog, promptDialog } from "@/lib/appDialog";

const views = {
  "/favorites": { key: "favorites", title: "المفضلة", icon: Heart },
  "/watchlist": { key: "watches", title: "قائمة المتابعة", icon: BellRing },
  "/my-listings": { key: "mine", title: "إعلاناتي", icon: List },
  "/offers": { key: "offers", title: "العروض والمفاوضات", icon: Tag },
  "/following": { key: "following", title: "متابعاتي", icon: Users },
  "/saved-searches": { key: "saved", title: "الأبحاث المحفوظة", icon: Bookmark },
  "/hidden-listings": { key: "hidden", title: "الإعلانات المخفية", icon: EyeOff }, // i18n-data: title is a translation key, rendered via t(config.title)
};
const randomKey = () => globalThis.crypto?.randomUUID?.() || `web-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const rowsOf = (payload) => Array.isArray(payload) ? payload : Array.isArray(payload?.items) ? payload.items : [];

export default function AccountCollectionPage() {
  const { t } = useI18n();
  const { country } = useCountry();
  const location = useLocation();
  const config = views[location.pathname] || views["/favorites"];
  const Icon = config.icon;
  const [rows, setRows] = useState([]);
  const [following, setFollowing] = useState({ categories: [], sellers: [] });
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [actionBusy, setActionBusy] = useState("");
  const [runResult, setRunResult] = useState(null);
  const [mutedSearches, setMutedSearches] = useState(new Set());
  const [reconfirmDue, setReconfirmDue] = useState({});

  const endpoint = useMemo(() => ({ favorites: "/favorites", watches: "/watches", mine: "/listings/me/mine", offers: "/offers/mine", following: "/following", saved: "/search/saved", hidden: "/hidden-listings" }[config.key]), [config.key]);
  const load = useCallback(async () => {
    setBusy(true); setError(""); setRunResult(null);
    try {
      const { data } = await api.get(endpoint, { params: { country_code: country } });
      if (config.key === "saved") {
        // Slice A: one mutes fetch drives every row's mute toggle.
        try {
          const { data: mutes } = await api.get("/notification-mutes", { params: { country_code: country } });
          setMutedSearches(new Set(rowsOf(mutes).filter((m) => m.scope === "search").map((m) => m.target_id)));
        } catch (_) { setMutedSearches(new Set()); }
      }
      if (config.key === "mine") {
        // Batch 3: still-available prompts keyed by listing id.
        try {
          const { data: due } = await api.get("/listings/reconfirm-due", { params: { country_code: country } });
          setReconfirmDue(Object.fromEntries((due?.items || []).map((d) => [d.id, d])));
        } catch (_) { setReconfirmDue({}); }
      }
      if (config.key === "following") setFollowing(data || { categories: [], sellers: [] });
      else setRows(rowsOf(data));
    } catch (err) { setRows([]); setFollowing({ categories: [], sellers: [] }); setError(err?.response?.data?.detail || t("تعذر تحميل البيانات")); }
    finally { setBusy(false); }
  }, [endpoint, country, config.key, t]);
  useEffect(() => { load(); }, [load]);

  const perform = async (id, task, after) => {
    setActionBusy(id);
    try { await task(); after?.(); }
    catch (e) { setError(e?.response?.data?.detail || t("تعذر تنفيذ الإجراء")); }
    finally { setActionBusy(""); }
  };
  const decide = (offer, action) => perform(`${offer.id}-${action}`, async () => {
    let counter_amount;
    if (action === "counter") {
      const proposed = await promptDialog(t("أدخل قيمة العرض المضاد"), String(offer.amount || ""));
      counter_amount = Number(proposed);
      if (!Number.isFinite(counter_amount) || counter_amount <= 0) throw new Error(t("قيمة العرض غير صالحة"));
    }
    await api.patch(`/listing-offers/${offer.id}`, { action, counter_amount, client_action_id: randomKey() });
  }, load);
  const runSearch = (row) => perform(`run-${row.id}`, async () => {
    const { data } = await api.get(`/search/saved/${row.id}/run`, { params: { country_code: country } });
    setRunResult({ label: row.q, items: rowsOf(data?.items), total: data?.total || 0 });
  });

  const empty = <div className="py-20 text-center rounded-3xl border border-dashed border-[var(--border)] bg-[var(--surface)]"><Search className="w-10 h-10 mx-auto mb-3 text-[var(--text-muted)]" /><p className="font-arabic font-bold text-[var(--text)]">{t("لا توجد بيانات بعد")}</p><Link to="/" className="inline-flex mt-4 px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm">{t("استكشف الإعلانات")}</Link></div>;
  const Action = ({ id, onClick, children, danger = false }) => <button disabled={actionBusy === id} onClick={onClick} className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-arabic font-bold disabled:opacity-50 ${danger ? "bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300" : "bg-[var(--primary)]/10 text-[var(--primary)]"}`}>{children}</button>;

  return <main className="max-w-6xl mx-auto px-3 sm:px-6 py-5 pb-28">
    <div className="flex items-center justify-between gap-3 mb-5"><div className="flex items-center gap-3 min-w-0"><div className="w-11 h-11 rounded-2xl bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center shrink-0"><Icon className="w-5 h-5" /></div><div className="min-w-0"><h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)] truncate">{t(config.title)}</h1><p className="text-xs text-[var(--text-muted)] font-arabic-body">{t("البيانات مرتبطة بالدولة المختارة")}: {country}</p></div></div><button onClick={load} disabled={busy} className="p-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] disabled:opacity-50" aria-label={t("تحديث")}><RefreshCw className={`w-4 h-4 ${busy ? "animate-spin" : ""}`} /></button></div>
    {error && <div className="mb-4 rounded-2xl border border-red-300/50 bg-red-50 dark:bg-red-950/20 text-red-700 dark:text-red-300 p-4 text-sm font-arabic-body flex justify-between gap-3"><span>{error}</span><button onClick={load} className="underline font-bold shrink-0">{t("إعادة المحاولة")}</button></div>}
    {config.key === "mine" && <MyTrustPanel t={t} />}
    {busy ? <div className="py-20 text-center text-[var(--text-muted)] font-arabic-body">{t("جاري التحميل...")}</div> : config.key === "following" ? <Following data={following} country={country} Action={Action} perform={perform} t={t} reload={load} /> : rows.length === 0 ? empty : <CollectionRows kind={config.key} rows={rows} Action={Action} perform={perform} decide={decide} runSearch={runSearch} country={country} t={t} reload={load} mutedSearches={mutedSearches} reconfirmDue={reconfirmDue} />}
    {runResult && <section className="mt-7"><div className="flex items-center justify-between mb-3"><h2 className="font-arabic font-black text-lg text-[var(--text)]">{t("نتائج البحث المحفوظ")}: {runResult.label}</h2><span className="text-xs text-[var(--text-muted)]">{runResult.total}</span></div>{runResult.items.length ? <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">{runResult.items.map((item) => <ListingCard key={item.id} listing={item} />)}</div> : empty}</section>}
  </main>;
}

function CollectionRows({ kind, rows, Action, perform, decide, runSearch, country, t, reload, mutedSearches, reconfirmDue }) {
  if (["favorites", "watches", "mine", "hidden"].includes(kind)) {
    return <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">{rows.map((row) => { const listing = row.listing || row; const id = listing.id || row.listing_id; return <div key={id} className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden"><ListingCard listing={listing} showHide={kind !== "hidden"} />{kind === "favorites" && <div className="p-3 pt-0"><Action id={`fav-${id}`} danger onClick={() => perform(`fav-${id}`, () => api.delete(`/favorites/${id}`), reload)}><Heart className="w-3.5 h-3.5" />{t("إزالة من المفضلة")}</Action></div>}{kind === "hidden" && <div className="p-3 pt-0"><Action id={`unhide-${id}`} onClick={() => perform(`unhide-${id}`, () => api.delete(`/hidden-listings/${id}`), reload)}><Eye className="w-3.5 h-3.5" />{t("إظهار الإعلان")}</Action></div>}{kind === "watches" && <div className="p-3 pt-0 flex items-center justify-between gap-2"><span className="text-[11px] text-[var(--text-muted)] font-arabic-body">{row.target_price ? `${t("تنبيه عند")} ${Number(row.target_price).toLocaleString()}` : t("متابعة الإعلان")}</span><Action id={`watch-${id}`} danger onClick={() => perform(`watch-${id}`, () => api.delete(`/watches/${id}`), reload)}><Trash2 className="w-3.5 h-3.5" />{t("إلغاء المتابعة")}</Action></div>}{kind === "mine" && (listing.quality_score != null || listing.moderation === "rejected" || listing.status === "rejected" || reconfirmDue?.[id]) && <div className="p-3 pt-0 space-y-2"><QualitySummary score={listing.quality_score} grade={listing.quality_grade} tips={listing.quality_tips} /><AppealBlock listing={listing} onDone={reload} />{reconfirmDue?.[id] && <ReconfirmPrompt item={reconfirmDue[id]} onDone={reload} />}</div>}{kind === "mine" && ["active", "expired"].includes(listing.status) && <div className="p-3 pt-0 flex flex-wrap items-center gap-2">{listing.status === "active" && !reconfirmDue?.[id] && <Action id={`avail-${id}`} onClick={() => perform(`avail-${id}`, () => api.post(`/listings/${id}/confirm-availability`), reload)}><Check className="w-3.5 h-3.5" />{t("تأكيد التوفر")}</Action>}<Action id={`renew-${id}`} onClick={() => perform(`renew-${id}`, () => api.post(`/listings/${id}/renew`, {}), reload)}><RotateCcw className="w-3.5 h-3.5" />{t("تجديد الإعلان")}</Action>{listing.days_left != null && listing.status === "active" && <span data-testid={`expiry-${id}`} className={`text-[11px] font-arabic-body ${listing.days_left <= 3 ? "text-amber-600 font-bold" : "text-[var(--text-muted)]"}`}>{t("ينتهي خلال")} {listing.days_left} {t("يوم")}</span>}{listing.status === "expired" && <span className="text-[11px] font-arabic-body text-red-600 font-bold">{t("انتهى — جدّده ليظهر مجددًا")}</span>}</div>}</div>; })}</div>;
  }
  if (kind === "offers") return <div className="space-y-3">{rows.map((offer) => <OfferRow key={offer.id} offer={offer} Action={Action} decide={decide} t={t} />)}</div>;
  return <div className="space-y-3">{rows.map((row) => <div key={row.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 flex flex-wrap items-center justify-between gap-3"><div className="min-w-0"><p className="font-arabic font-bold text-[var(--text)] truncate">{row.q}</p><p className="text-xs text-[var(--text-muted)] font-arabic-body">{[row.category, row.city, row.min_price != null ? `${row.min_price}–${row.max_price ?? "∞"}` : null].filter(Boolean).join(" · ") || country}</p><p className="text-[11px] text-[var(--text-muted)] mt-1">{row.alerts_enabled === false ? t("التنبيهات متوقفة") : t("تنبيهات مفعلة")}</p></div><div className="flex gap-2 flex-wrap"><MuteButton scope="search" targetId={row.id} variant="inline" initialMuted={mutedSearches?.has(row.id)} label={t("كتم إشعارات هذا البحث")} unlabel={t("إلغاء كتم إشعارات هذا البحث")} /><Action id={`run-${row.id}`} onClick={() => runSearch(row)}><Eye className="w-3.5 h-3.5" />{t("تشغيل")}</Action><Action id={`saved-${row.id}`} danger onClick={() => perform(`saved-${row.id}`, () => api.delete(`/search/saved/${row.id}`, { params: { country_code: country } }), reload)}><Trash2 className="w-3.5 h-3.5" />{t("حذف")}</Action></div></div>)}</div>;
}

function OfferRow({ offer, Action, decide, t }) {
  const sellerPending = offer.is_seller && offer.status === "pending";
  const buyerCountered = !offer.is_seller && offer.status === "countered";
  const label = offer.status === "accepted" ? t("مقبول") : offer.status === "rejected" ? t("مرفوض") : offer.status === "expired" ? t("منتهي") : offer.status === "countered" ? t("عرض مضاد") : t("قيد المراجعة");
  return <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"><div className="flex items-center justify-between gap-3"><Link to={`/listing/${offer.listing_id}`} className="min-w-0 flex items-center gap-3"><div className="w-10 h-10 rounded-xl bg-[var(--primary)]/10 text-[var(--primary)] flex items-center justify-center"><Tag className="w-5 h-5" /></div><div className="min-w-0"><p className="font-arabic font-bold text-[var(--text)] truncate">{offer.listing?.title || t("إعلان غير متاح")}</p><p className="text-xs text-[var(--text-muted)]">{offer.is_seller ? t("عرض وارد") : t("عرضي")} · {Number(offer.amount || 0).toLocaleString()} {offer.currency || ""}</p></div></Link><span className="text-[10px] rounded-full px-2 py-1 bg-[var(--surface-elevated)] text-[var(--text-muted)] font-arabic font-bold">{label}</span></div>{offer.expires_at && !["accepted", "rejected", "expired"].includes(offer.status) && <p className="mt-2 text-[11px] text-amber-700 dark:text-amber-300 font-arabic-body">{t("ينتهي")}: {new Date(offer.expires_at).toLocaleString()}</p>}{(sellerPending || buyerCountered) && <div className="mt-3 flex flex-wrap gap-2">{sellerPending && <Action id={`${offer.id}-counter`} onClick={() => decide(offer, "counter")}><RotateCcw className="w-3.5 h-3.5" />{t("عرض مضاد")}</Action>}<Action id={`${offer.id}-accept`} onClick={() => decide(offer, "accept")}><Check className="w-3.5 h-3.5" />{t("قبول")}</Action><Action id={`${offer.id}-reject`} danger onClick={() => decide(offer, "reject")}><X className="w-3.5 h-3.5" />{t("رفض")}</Action></div>}</div>;
}

function Following({ data, country, Action, perform, t, reload }) {
  const cats = data?.categories || [], sellers = data?.sellers || [];
  const [allCats, setAllCats] = useState([]);
  useEffect(() => {
    let alive = true;
    api.get("/meta/categories").then(({ data: rows }) => {
      if (alive) setAllCats((Array.isArray(rows) ? rows : []).filter((c) => c.key && c.key !== "all"));
    }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const followed = new Set(cats.map((c) => c.category));
  const picker = allCats.length ? <section data-testid="category-follow-picker"><h2 className="font-arabic font-black text-base text-[var(--text)] mb-3">{t("متابعة تصنيف")}</h2><div className="flex flex-wrap gap-2">{allCats.map((c) => followed.has(c.key)
    ? <span key={c.key} className="inline-flex items-center gap-1.5 rounded-full px-3 py-2 min-h-11 text-xs font-arabic font-bold bg-[var(--primary)] text-[var(--primary-fg)]">{c.name_ar || c.key}</span>
    : <button key={c.key} type="button" data-testid={`follow-category-${c.key}`} onClick={() => perform(`follow-cat-${c.key}`, () => api.post(`/follow/category/${encodeURIComponent(c.key)}`, null, { params: { country_code: country } }), reload)} className="inline-flex items-center gap-1.5 rounded-full px-3 py-2 min-h-11 text-xs font-arabic font-bold border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]">{c.name_ar || c.key} · {t("متابعة")}</button>)}</div></section> : null;
  if (!cats.length && !sellers.length) return <div className="space-y-6">{picker}<div className="py-20 text-center rounded-3xl border border-dashed border-[var(--border)] bg-[var(--surface)]"><Users className="w-10 h-10 mx-auto mb-3 text-[var(--text-muted)]" /><p className="font-arabic font-bold text-[var(--text)]">{t("لا توجد متابعات بعد")}</p></div></div>;
  return <div className="space-y-6">{picker}<section><h2 className="font-arabic font-black text-base text-[var(--text)] mb-3">{t("التصنيفات")}</h2><div className="space-y-2">{cats.map((row) => <div key={row.category} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 flex items-center justify-between gap-3"><Link to={`/?category=${encodeURIComponent(row.category)}`} className="font-arabic font-bold text-[var(--text)]">{row.category}</Link><Action id={`cat-${row.category}`} danger onClick={() => perform(`cat-${row.category}`, () => api.delete(`/follow/category/${encodeURIComponent(row.category)}`, { params: { country_code: country } }), reload)}><Trash2 className="w-3.5 h-3.5" />{t("إلغاء المتابعة")}</Action></div>)}</div></section><section><h2 className="font-arabic font-black text-base text-[var(--text)] mb-3">{t("البائعون")}</h2><div className="space-y-2">{sellers.map((row) => <div key={row.seller_id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 flex items-center justify-between gap-3"><Link to={`/seller/${row.seller_id}`} className="flex items-center gap-3 min-w-0"><div className="w-10 h-10 rounded-full bg-[var(--primary)]/10 overflow-hidden flex items-center justify-center text-[var(--primary)] font-bold">{row.seller?.avatar_url ? <img src={row.seller.avatar_url} alt={row.seller?.name || ""} loading="lazy" decoding="async" width={40} height={40} className="w-full h-full object-cover" /> : String(row.seller?.name || t("بائع")).slice(0, 1)}</div><div className="min-w-0"><p className="font-arabic font-bold text-[var(--text)] truncate">{row.seller?.name || t("بائع")}</p><p className="text-[11px] text-[var(--text-muted)]">{row.seller?.verified ? t("موثّق") : t("بائع")}{row.seller?.seller_trust?.score != null ? ` · ${t("درجة الموثوقية")} ${row.seller.seller_trust.score}` : ""}</p></div></Link><Action id={`seller-${row.seller_id}`} danger onClick={() => perform(`seller-${row.seller_id}`, () => api.post(`/sellers/${row.seller_id}/follow`, null, { params: { country_code: country } }), reload)}><Trash2 className="w-3.5 h-3.5" />{t("إلغاء المتابعة")}</Action></div>)}</div></section></div>;
}

function MyTrustPanel({ t }) {
  const [trust, setTrust] = useState(null);
  const [masked, setMasked] = useState(null);
  useEffect(() => {
    let active = true;
    api.get("/users/me/trust").then(({ data }) => { if (active) setTrust(data); }).catch(() => {});
    api.get("/meta/lifecycle").then(({ data }) => { if (active) setMasked(data?.masked_numbers || null); }).catch(() => {});
    return () => { active = false; };
  }, []);
  if (!trust) return null;
  return (
    <section data-testid="my-trust-panel" className="mb-5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2 mb-1">
        <h2 className="font-arabic font-black text-base text-[var(--text)]">{t("مستوى ثقتك كبائع")}</h2>
        <TrustBadge trust={trust} />
        {!trust.badge && <span className="text-[11px] font-arabic-body text-[var(--text-muted)]">{t(TRUST_TIER_LABELS.new)} — {t("لا شارة بعد")}</span>}
        <span className="text-xs font-latin text-[var(--text-muted)]">{trust.score}/100</span>
      </div>
      <p className="text-xs text-[var(--text-muted)] font-arabic-body mb-3">{t("كيف ترفع مستواك؟ المستوى يُحسب من إشارات حقيقية فقط، ولا يُشترى بالنقاط. التوثيق لا يعني ضمانًا للمشتري.")}</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {(trust.criteria || []).map((c) => (
          <div key={c.key} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2">
            <span className={`text-xs font-arabic font-bold ${c.earned ? "text-emerald-600" : "text-[var(--text-muted)]"}`}>{c.earned ? <Check className="w-3.5 h-3.5 inline-block align-[-2px] me-0.5" /> : null}{t(TRUST_CRITERION_LABELS[c.key] || c.key)}{c.value != null ? ` (${c.value})` : ""}</span>
            <span className="text-[11px] font-latin text-[var(--text-muted)]">{c.points}/{c.max_points}</span>
          </div>
        ))}
      </div>
      {masked && !masked.available && (
        <p data-testid="masked-number-note" className="mt-3 text-[11px] text-[var(--text-muted)] font-arabic-body">
          {t("الرقم المقنّع (إخفاء رقمك عن المشترين) قيد التجهيز ولم يُفعَّل بعد — تواصل حاليًا عبر الشات داخل المنصة لحماية رقمك.")}
        </p>
      )}
    </section>
  );
}
