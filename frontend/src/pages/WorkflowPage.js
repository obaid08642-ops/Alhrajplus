import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { demandPrefillQuery } from "@/lib/searchRecovery";
import api from "@/lib/api";
import { useI18n } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import { useAuth } from "@/contexts/AuthContext";
import { LifeBuoy, Plus, RefreshCw, Send, ShoppingBag } from "lucide-react";
import LocationPicker from "@/components/LocationPicker";
import { selectionToIds, selectionNames } from "@/lib/locationSelection";
import { SupportTicketThread } from "@/components/account/AccountPanels";
import { WantedMatches } from "@/components/NovelBits";
import useFocusOnMount from "@/hooks/useFocusOnMount";
import useFocusTrap from "@/hooks/useFocusTrap";

const MAX_ROWS = 200;

const BAD_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
const field = (o, k) => { try { return o == null ? undefined : o[k]; } catch (_) { return undefined; } };
const cleanText = (v, max) => {
    const s = typeof v === "string" ? v
        : typeof v === "number" && Number.isFinite(v) ? String(v) : "";
    return s.replace(BAD_CHARS, "").slice(0, max);
};
const safeId = (v) => {
    if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? v : null;
    if (typeof v !== "string") return null;
    const s = v.trim();
    return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(s)
        && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null;
};
const safeCountry = (v) => (typeof v === "string" && /^[A-Za-z]{2}$/.test(v.trim())
    ? v.trim().toUpperCase() : "");
const errorText = (e, fallback) => {
    const detail = field(field(field(e, "response"), "data"), "detail");
    return cleanText(detail, 500).trim() || fallback;
};
const shallowClean = (row) => {
    let copy;
    try { copy = { ...row }; } catch (_) { return null; }
    for (const k of Object.keys(copy)) {
        const v = copy[k];
        if (typeof v === "string") copy[k] = cleanText(v, 5000);
        else if (Array.isArray(v)) { try { copy[k] = v.slice(0, 50); } catch (_) { copy[k] = []; } }
    }
    return copy;
};
const cleanRows = (items, cleanOne, max) => {
    if (!Array.isArray(items)) return [];
    const out = []; const seen = new Set();
    let list; try { list = items.slice(0, max * 2); } catch (_) { return []; }
    for (const item of list) {
        if (out.length >= max) break;
        let row = null;
        try { row = cleanOne(item); } catch (_) { row = null; }
        if (!row || seen.has(String(row.id))) continue;
        seen.add(String(row.id)); out.push(row);
    }
    return out;
};

const cleanWorkflowRow = (r) => {
    if (!r || typeof r !== "object" || Array.isArray(r)) return null;
    const id = safeId(field(r, "id"));
    if (id == null) return null;
    const copy = shallowClean(r);
    if (!copy) return null;
    return { ...copy, id, user_id: safeId(field(r, "user_id")),
        title: cleanText(field(r, "title"), 300),
        subject: cleanText(field(r, "subject"), 300),
        description: cleanText(field(r, "description"), 5000),
        message: cleanText(field(r, "message"), 5000),
        status: cleanText(field(r, "status"), 64),
        category: cleanText(field(r, "category"), 100),
        country_code: safeCountry(field(r, "country_code")),
        created_at: cleanText(field(r, "created_at"), 64) };
};
const strictBudget = (v) => {
    if (v === "" || v == null) return null;
    if (typeof v !== "string" || !/^\d{1,13}(\.\d{1,2})?$/.test(v.trim())) return undefined;
    const n = Number(v.trim());
    return Number.isFinite(n) && n >= 0 && n <= 1000000000000 ? n : undefined;
};
const cleanKeywords = (v) => cleanText(v, 2000).split(/[,\u060c]/)
    .map((k) => k.trim().slice(0, 50)).filter(Boolean).slice(0, 16);
const pickLocationIds = (location) => {
    let ids = {};
    try { ids = selectionToIds(location) || {}; } catch (_) { ids = {}; }
    const out = {};
    for (const k of ["region_id", "city_id", "district_id", "location_id"]) {
        const v = safeId(field(ids, k));
        if (v != null) out[k] = v;
    }
    return out;
};
const locationCity = (location) => {
    try { return cleanText(field(selectionNames(location), "city"), 100); }
    catch (_) { return ""; }
};
const safeDateTime = (v) => {
    const d = new Date(cleanText(v, 64));
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
};
const oneOf = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
export default function WorkflowPage({ kind = "buy" }) {
  const { t } = useI18n();
  const { country } = useCountry();
  const { user, loading: authLoading } = useAuth();
  const [tab, setTab] = useState("board");
  const isBuy = kind === "buy";
  const routerLocation = useLocation();
  // Zero-result demand capture: /buy-requests?q=... arrives with the
  // searched words; prefill title+keywords so nothing is retyped.
  const prefillQ = isBuy ? demandPrefillQuery(routerLocation?.search) : "";
  const [rows, setRows] = useState([]);
  const [form, setForm] = useState(isBuy ? { title: prefillQ, category: "", subcategory: "", keywords: prefillQ, condition: "any", alerts_enabled: true, description: "", budget_min: "", budget_max: "", city: "" } : { subject: "", message: "", category: "general", priority: "normal" });
  const [location, setLocation] = useState({});
  useEffect(() => { setLocation({}); }, [country]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [loadError, setLoadError] = useState("");
  const routeParams = useParams();
  const deepTicketId = !isBuy ? safeId(field(routeParams, "ticketId")) : null;
  const [openTicket, setOpenTicket] = useState(null);
  useEffect(() => { if (deepTicketId) setOpenTicket(deepTicketId); }, [deepTicketId]);
  const [respondRow, setRespondRow] = useState(null);
  const [boardCategory, setBoardCategory] = useState("");
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  // Journey-remaining: optional buy/support fields fold behind one
  // toggle — title+category+description (buy) and subject+message
  // (support) are the whole required journey.
  const [optionalOpen, setOptionalOpen] = useState(false);
  const respondRef = useFocusOnMount(Boolean(respondRow));
  const [respondText, setRespondText] = useState("");
  const [categories, setCategories] = useState([]);
  useEffect(() => {
    if (!isBuy) return undefined;
    let cancelled = false;
    api.get("/meta/categories", { params: country ? { country, view: "summary" } : { view: "summary" } })
      .then(({ data }) => {
        if (cancelled) return;
        const rows = Array.isArray(data?.items) ? data.items : [];
        setCategories(rows.slice(0, 100).map((c) => ({
          slug: cleanText(c?.slug || c?.key, 64),
          name: cleanText(c?.name_ar || c?.name, 100),
          subcategories: (Array.isArray(c?.subcategories) ? c.subcategories : [])
            .slice(0, 100).map((sub) => ({
              slug: cleanText(sub?.slug || sub?.key, 64),
              name: cleanText(sub?.name_ar || sub?.name, 100),
            })).filter((sub) => sub.slug),
        })).filter((c) => c.slug));
      })
      .catch(() => { if (!cancelled) setCategories([]); });
    return () => { cancelled = true; };
  }, [isBuy, country]);
  // Deep link from a buy-match/response notification:
  // /buy-requests?request={id} opens "mine" on that request.
  const focusRequestId = isBuy
    ? new URLSearchParams(routerLocation?.search || "").get("request") : null;
  useEffect(() => {
    if (focusRequestId) setTab("mine");
  }, [focusRequestId]);

  const PAGE = 50;
  const load = useCallback(async () => {
    // The buy board and "mine" both need a session server-side;
    // guests get the sign-in card, never a load-error banner.
    if (isBuy && !user) {
      setRows([]); setHasMore(false); setLoadError("");
      setLoading(false); return;
    }
    setLoading(true); setMessage(""); setLoadError("");
    const path = isBuy ? (tab === "mine" ? "/buy-requests/mine" : "/buy-requests") : "/support/tickets";
    try {
      const cc = safeCountry(country);
      const params = { ...(cc ? { country_code: cc } : {}) };
      if (isBuy) {
        params.limit = PAGE; params.offset = 0;
        if (tab === "board" && boardCategory) {
          params.category = boardCategory;
        }
      }
      const r = await api.get(path, { params });
      const data = field(r, "data");
      const raw = Array.isArray(data) ? data : field(data, "items");
      setRows(cleanRows(raw, cleanWorkflowRow, MAX_ROWS));
      setHasMore(isBuy && Array.isArray(raw) && raw.length >= PAGE);
    }
    catch (e) { setRows([]); setHasMore(false); const msg = errorText(e, t("تعذر تحميل البيانات")); setMessage(msg); setLoadError(msg); }
    finally { setLoading(false); }
  }, [country, isBuy, t, tab, user, boardCategory]);
  const loadMore = async () => {
    if (loadingMore || !hasMore || !isBuy || !user) return;
    setLoadingMore(true);
    try {
      const cc = safeCountry(country);
      const params = { ...(cc ? { country_code: cc } : {}),
        limit: PAGE, offset: rows.length };
      if (tab === "board" && boardCategory) {
        params.category = boardCategory;
      }
      const path = tab === "mine" ? "/buy-requests/mine" : "/buy-requests";
      const r = await api.get(path, { params });
      const data = field(r, "data");
      const raw = Array.isArray(data) ? data : field(data, "items");
      const next = cleanRows(raw, cleanWorkflowRow, MAX_ROWS);
      setRows((prev) => [...prev,
        ...next.filter((row) => !prev.some((x) => x.id === row.id))]
        .slice(0, MAX_ROWS * 4));
      setHasMore(Array.isArray(raw) && raw.length >= PAGE);
    } catch (e) {
      setLoadError(errorText(e, t("تعذر تحميل البيانات")));
    } finally { setLoadingMore(false); }
  };
  useEffect(() => { load(); }, [load]);

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setMessage("");
    try {
      let payload;
      if (isBuy) {
        const budgetMin = strictBudget(form.budget_min);
        const budgetMax = strictBudget(form.budget_max);
        if (budgetMin === undefined || budgetMax === undefined
            || (budgetMin != null && budgetMax != null && budgetMin > budgetMax)) {
          setMessage(t("تعذر حفظ البيانات")); return;
        }
        const cc = safeCountry(country);
        payload = { title: cleanText(form.title, 200), category: cleanText(form.category, 100),
          subcategory: cleanText(form.subcategory, 100) || null,
          keywords: cleanKeywords(form.keywords).length
            ? cleanKeywords(form.keywords)
            : cleanKeywords(cleanText(form.title, 200).split(/\s+/).join(",")),
          condition: oneOf(form.condition, ["any", "new", "used"], "any"),
          alerts_enabled: form.alerts_enabled === true,
          description: cleanText(form.description, 5000),
          ...(cc ? { country_code: cc } : {}), ...pickLocationIds(location),
          city: locationCity(location) || cleanText(form.city, 100),
          budget_min: budgetMin, budget_max: budgetMax };
      } else {
        payload = { subject: cleanText(form.subject, 200), message: cleanText(form.message, 5000),
          category: oneOf(form.category, ["general", "account", "listing", "chat", "safety", "technical", "other"], "general"),
          priority: oneOf(form.priority, ["low", "normal", "high"], "normal") };
      }
      await api.post(isBuy ? "/buy-requests" : "/support/tickets", payload); setMessage(t("تم الحفظ بنجاح")); setForm(isBuy ? { title: "", category: "", subcategory: "", keywords: "", condition: "any", alerts_enabled: true, description: "", budget_min: "", budget_max: "", city: "" } : { subject: "", message: "", category: "general", priority: "normal" }); setLocation({}); await load(); }
    catch (e2) { setMessage(errorText(e2, t("تعذر حفظ البيانات"))); }
    finally { setBusy(false); }
  };
  const set = (key, value) => setForm((x) => ({ ...x, [key]: typeof value === "string" ? value.slice(0, 5000) : value }));
  // In-app dialog instead of window.prompt (last native prompt in the
  // web app; #406 replaced the rest via lib/appDialog, which this page
  // cannot import until that PR merges, so the dialog lives here).
  const respond = (row) => { setRespondText(""); setRespondRow(row); };
  const submitRespond = async (e) => {
    e.preventDefault();
    const text = cleanText(respondText, 2000).trim();
    const id = safeId(field(respondRow, "id"));
    if (id == null || !text) return;
    try { await api.post(`/buy-requests/${encodeURIComponent(id)}/respond`, { message: text }); setMessage(t("تم إرسال ردك")); setRespondRow(null); }
    catch (e2) { setMessage(errorText(e2, t("تعذر حفظ البيانات"))); }
  };
  if (!isBuy && !authLoading && !user) return <main className="max-w-xl mx-auto px-4 py-16 text-center font-arabic-body" data-testid="support-guest">
    <LifeBuoy className="w-10 h-10 mx-auto mb-3 text-[var(--text-muted)]" />
    <h1 className="font-arabic font-black text-xl text-[var(--text)] mb-2">{t("الدعم والمساعدة")}</h1>
    <p className="text-sm text-[var(--text-muted)] mb-5">{t("سجل الدخول لإنشاء تذكرة دعم ومتابعة الردود عليها، أو راسلنا مباشرة دون حساب.")}</p>
    <div className="flex flex-wrap justify-center gap-2">
      <Link to={`/login?returnTo=${encodeURIComponent("/support")}`} data-testid="support-guest-login-btn" className="inline-block bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{t("تسجيل الدخول")}</Link>
      <Link to="/contact" data-testid="support-guest-contact-btn" className="inline-block border border-[var(--border)] text-[var(--text)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{t("تواصل معنا")}</Link>
    </div>
  </main>;
  return <main className="max-w-5xl mx-auto px-3 sm:px-6 py-5 pb-6">
    <div className="flex items-center justify-between gap-3 mb-5"><div className="flex items-center gap-3"><div className="w-11 h-11 rounded-2xl bg-[var(--primary)]/12 text-[var(--primary-text)] flex items-center justify-center">{isBuy ? <ShoppingBag className="w-5 h-5" /> : <LifeBuoy className="w-5 h-5" />}</div><div><h1 className="font-arabic font-bold text-xl sm:text-2xl text-[var(--text)]">{t(isBuy ? "طلبات الشراء" : "الدعم والمساعدة")}</h1><p className="text-xs text-[var(--text-muted)]">{t(isBuy ? "اطلب منتجًا أو خدمة من البائعين في الدولة المختارة" : "أنشئ تذكرة وتابع حالتها مع فريق الدعم")}</p></div></div><button type="button" onClick={load} className="p-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)]" aria-label={t("تحديث")}><RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} /></button></div>
    {message && <div className="mb-4 p-3 rounded-xl bg-[var(--surface)] border border-[var(--border)] text-sm font-arabic-body">{message}</div>}
    {loadError && <div role="alert" data-testid="workflow-error" className="mb-4 p-3 rounded-xl bg-[var(--danger)]/20 border border-[var(--danger)] text-sm font-arabic-body text-[var(--danger)] flex flex-wrap items-center gap-3"><span className="flex-1">{loadError}</span><button type="button" onClick={load} data-testid="workflow-retry" className="min-h-11 rounded-xl px-3 py-1.5 text-xs font-arabic font-bold border border-[var(--danger)]/50">{t("إعادة المحاولة")}</button></div>}
    {isBuy && !authLoading && !user ? (
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-4 sm:p-6 mb-6 text-center" data-testid="buy-requests-guest">
        <p className="text-sm text-[var(--text-muted)] font-arabic-body mb-4">{t("اطلب منتجًا أو خدمة من البائعين في الدولة المختارة")}</p>
        <Link to={`/login?returnTo=${encodeURIComponent("/buy-requests")}`} data-testid="buy-requests-guest-login-btn" className="inline-block bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 rounded-full font-arabic font-bold text-sm">{t("تسجيل الدخول")}</Link>
      </div>
    ) : (
    <form id="workflow-create" onSubmit={submit} className="bg-[var(--surface)] border border-[var(--border)] rounded-3xl p-4 sm:p-6 mb-6 space-y-3">
      {isBuy ? <><input aria-label={t("عنوان الطلب")} required minLength={3} value={form.title} onChange={e => set("title", e.target.value)} placeholder={t("عنوان الطلب")} className="field" /><select aria-label={t("الفئة")} required value={form.category} onChange={e => { set("category", e.target.value); set("subcategory", ""); }} className="field"><option value="">{t("اختر الفئة")}</option>{categories.map((c) => <option key={c.slug} value={c.slug}>{c.name || c.slug}</option>)}</select><button type="button" data-testid="buy-optional-toggle" aria-expanded={optionalOpen} onClick={() => setOptionalOpen(!optionalOpen)} className="text-xs text-[var(--primary-text)] font-bold font-arabic-body py-1">{optionalOpen ? t("إخفاء التفاصيل الاختيارية") : t("تفاصيل اختيارية (الميزانية، الموقع، الحالة، الكلمات المفتاحية)")}</button>{optionalOpen && <><select aria-label={t("الفئة الفرعية")} value={form.subcategory} onChange={e => set("subcategory", e.target.value)} className="field"><option value="">{t("كل الفئات الفرعية")}</option>{(categories.find((c) => c.slug === form.category)?.subcategories || []).map((sub) => <option key={sub.slug} value={sub.slug}>{sub.name || sub.slug}</option>)}</select><div className="grid sm:grid-cols-2 gap-3"><input aria-label={t("الميزانية من")} type="number" inputMode="numeric" min="0" value={form.budget_min} onChange={e => set("budget_min", e.target.value)} placeholder={t("الميزانية من")} className="field" /><input aria-label={t("الميزانية إلى")} type="number" inputMode="numeric" min="0" value={form.budget_max} onChange={e => set("budget_max", e.target.value)} placeholder={t("الميزانية إلى")} className="field" /></div><div className="grid sm:grid-cols-2 gap-3"><input aria-label={t("كلمات مفتاحية للمطابقة")} value={form.keywords} onChange={e => set("keywords", e.target.value)} placeholder={t("كلمات مفتاحية للمطابقة (افصل بفاصلة)")} className="field" /><select aria-label={t("حالة السلعة المطلوبة")} value={form.condition} onChange={e => set("condition", e.target.value)} className="field"><option value="any">{t("أي حالة")}</option><option value="new">{t("جديد")}</option><option value="used">{t("مستعمل")}</option></select></div>{country ? <LocationPicker country={country} value={location} onChange={setLocation} /> : null}</>}<label className="flex items-center gap-2 text-sm font-arabic-body text-[var(--text)]"><input type="checkbox" checked={!!form.alerts_enabled} onChange={e => set("alerts_enabled", e.target.checked)} />{t("نبّهني عند ظهور إعلان مطابق لطلبي")}</label><textarea aria-label={t("وصف الطلب")} required value={form.description} onChange={e => set("description", e.target.value)} placeholder={t("وصف الطلب")} className="field min-h-28" /></> : <><input aria-label={t("موضوع التذكرة")} required minLength={3} value={form.subject} onChange={e => set("subject", e.target.value)} placeholder={t("موضوع التذكرة")} className="field" /><button type="button" data-testid="support-optional-toggle" aria-expanded={optionalOpen} onClick={() => setOptionalOpen(!optionalOpen)} className="text-xs text-[var(--primary-text)] font-bold font-arabic-body py-1">{optionalOpen ? t("إخفاء التفاصيل الاختيارية") : t("تصنيف التذكرة وأولويتها (اختياري)")}</button>{optionalOpen && <div className="grid sm:grid-cols-2 gap-3"><select aria-label={t("الفئة")} value={form.category} onChange={e => set("category", e.target.value)} className="field"><option value="general">{t("عام")}</option><option value="account">{t("الحساب")}</option><option value="listing">{t("إعلان")}</option><option value="chat">{t("المحادثة")}</option><option value="safety">{t("السلامة")}</option><option value="technical">{t("مشكلة تقنية")}</option><option value="other">{t("أخرى")}</option></select><select aria-label={t("الأولوية")} value={form.priority} onChange={e => set("priority", e.target.value)} className="field"><option value="normal">{t("عادي")}</option><option value="high">{t("مرتفع")}</option><option value="low">{t("منخفض")}</option></select></div>}<textarea aria-label={t("اكتب رسالتك")} required value={form.message} onChange={e => set("message", e.target.value)} placeholder={t("اكتب رسالتك")} className="field min-h-28" /></>}
      <button type="submit" disabled={busy} className="inline-flex items-center gap-2 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-5 py-2.5 font-arabic font-bold disabled:opacity-50"><Send className="w-4 h-4" />{busy ? t("جاري الحفظ...") : t(isBuy ? "نشر طلب الشراء" : "إرسال التذكرة")}</button>
    </form>
    )}
    {isBuy && user && <div className="flex gap-2 mb-4"><button type="button" onClick={() => setTab("board")} className={`rounded-xl px-4 py-2 text-sm font-arabic font-bold border ${tab === "board" ? "bg-[var(--primary)] text-[var(--primary-fg)] border-transparent" : "bg-[var(--surface)] border-[var(--border)] text-[var(--text)]"}`}>{t("طلبات السوق")}</button><button type="button" onClick={() => setTab("mine")} className={`rounded-xl px-4 py-2 text-sm font-arabic font-bold border ${tab === "mine" ? "bg-[var(--primary)] text-[var(--primary-fg)] border-transparent" : "bg-[var(--surface)] border-[var(--border)] text-[var(--text)]"}`}>{t("طلباتي")}</button></div>}
    {isBuy && user && tab === "board" && (
      <div className="flex flex-wrap gap-2 mb-4" data-testid="buy-board-filter">
        <select value={boardCategory} aria-label={t("الفئة")}
          data-testid="buy-board-category"
          onChange={(e) => setBoardCategory(e.target.value)}
          className="field max-w-xs">
          <option value="">{t("كل الفئات")}</option>
          {categories.map((c) => (
            <option key={c.slug} value={c.slug}>{c.name || c.slug}</option>
          ))}
        </select>
      </div>
    )}
    <div className="space-y-3">{!loading && !loadError && rows.length === 0 && <div className="text-center py-10 text-[var(--text-muted)] font-arabic-body space-y-3" data-testid="workflow-empty"><p>{t("لا توجد بيانات بعد")}</p><a href="#workflow-create" data-testid="workflow-empty-cta" className="inline-block rounded-xl px-4 py-2 text-sm font-arabic font-bold bg-[var(--primary)] text-[var(--primary-fg)]">{t(isBuy ? "انشر طلب شراء" : "إرسال التذكرة")}</a></div>}{rows.map((row) => <article key={row.id} data-testid={`buy-request-${row.id}`} className={`bg-[var(--surface)] border rounded-2xl p-4 ${focusRequestId && String(row.id) === focusRequestId ? "border-[var(--primary)] ring-2 ring-[var(--primary)]/30" : "border-[var(--border)]"}`}><div className="flex items-start justify-between gap-3"><div><h2 className="font-arabic font-bold text-[var(--text)]">{row.title || row.subject}</h2><p className="text-sm text-[var(--text-muted)] mt-1">{row.description || row.message}</p></div><span className="text-xs rounded-full px-2.5 py-1 bg-[var(--primary)]/10 text-[var(--primary-text)]">{{ open: t("مفتوحة"), waiting_user: t("بانتظار ردك"), waiting_support: t("بانتظار الدعم"), closed: t("مغلقة") }[row.status] || row.status}</span></div><div className="mt-3 text-xs text-[var(--text-muted)]">{row.country_code || row.category || ""} · {safeDateTime(row.created_at)}</div>{!isBuy && <div className="mt-3"><button type="button" onClick={() => setOpenTicket(openTicket === row.id ? null : row.id)} className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary-text)]" data-testid={`support-open-${row.id}`}>{openTicket === row.id ? t("إخفاء الردود") : t("عرض الردود والرد")}</button>{openTicket === row.id && <SupportTicketThread ticketId={row.id} onReplied={load} />}</div>}{isBuy && tab === "mine" && row.user_id != null && String(row.user_id) === String(user?.id) && <WantedMatches request={row} onChanged={load} />}{isBuy && tab === "board" && user && String(row.user_id) !== String(user?.id) && <div className="mt-3"><button type="button" onClick={() => respond(row)} className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-arabic font-bold bg-[var(--primary)]/10 text-[var(--primary-text)]"><Send className="w-4 h-4" />{t("رد على الطلب")}</button></div>}</article>)}</div>
    {isBuy && hasMore && (
      <div className="mt-4 text-center">
        <button type="button" data-testid="buy-requests-more"
          onClick={loadMore} disabled={loadingMore}
          className="min-h-[44px] px-6 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-arabic font-bold text-sm disabled:opacity-50">
          {loadingMore ? t("جاري التحميل...") : t("عرض المزيد")}
        </button>
      </div>
    )}
    {respondRow && <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-[var(--media-overlay)] p-3">
      <RespondForm onSubmit={submitRespond} onClose={() => setRespondRow(null)} label={t("اكتب ردك للبائع أو المشتري")}>
        <label htmlFor="workflow-respond-text" className="font-arabic font-bold text-[var(--text)]">{t("اكتب ردك للبائع أو المشتري")}</label>
        <textarea id="workflow-respond-text" ref={respondRef} required maxLength={2000} value={respondText} onChange={e => setRespondText(e.target.value)} className="field min-h-28 w-full" data-testid="workflow-respond-input" />
        <div className="flex gap-2">
          <button type="submit" disabled={!respondText.trim()} className="flex-1 rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] px-4 py-2.5 font-arabic font-bold disabled:opacity-50" data-testid="workflow-respond-send">{t("إرسال")}</button>
          <button type="button" onClick={() => setRespondRow(null)} className="flex-1 rounded-xl border border-[var(--border)] px-4 py-2.5 font-arabic font-bold text-[var(--text)]">{t("إلغاء")}</button>
        </div>
      </RespondForm>
    </div>}
  </main>;
}

function RespondForm({ onSubmit, onClose, label, children }) {
  const trapRef = useFocusTrap(onClose);
  return (
    <form ref={trapRef} onSubmit={onSubmit} role="dialog" aria-modal="true" aria-label={label}
      className="shaary-sheet-enter w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-[var(--surface)] border border-[var(--border)] p-5 space-y-3">
      {children}
    </form>
  );
}
