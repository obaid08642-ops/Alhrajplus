import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useNavigate, useSearchParams } from "react-router-dom";
import { compressImageFile, captureVideoPoster, validateVideo } from "@/lib/mediaCompression";
import api, { formatApiError, API_BASE, tokenStore } from "@/lib/api";
import TaxonomyFields, { missingRequiredFields, visibleFields } from "@/components/TaxonomyFields";
import { trackEvent } from "@/lib/analytics";
import {
    allowedPriceModes, droppedFieldLabels, generatedDescription,
    isMeaningfulDraft, makeClientId, preserveCompatibleFields,
    priceModeOf, sellerTypeDefault, suggestedTitle as buildSuggestedTitle,
    validateAiFieldSuggestion,
} from "@/lib/postingJourney";
import { Upload, X, Image as ImageIcon, Video, ChevronRight, Check, MapPin, ChevronLeft, Sparkles, Camera as CameraIcon, Sparkle, Locate, Gavel, Briefcase, Wrench, Film, Tag, Search, Eye, Trash2, History, Phone, ChevronDown, Box, TriangleAlert, Star, Pencil, Circle } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n, tr } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import { MapContainer, TileLayer, Marker, useMapEvents } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import LocationPicker from "@/components/LocationPicker";
import { ExpectedDaysLine } from "@/components/listings/ValuationPanel";
import QualityScorePanel from "@/components/listings/QualityScore";
import SafetyNotice from "@/components/SafetyNotice";
import {
    DisclosureField, IdentifierField, RiskPreviewPanel,
} from "@/components/listings/TrustBits";
import {
    declarationError, disclosureRequired, identifierKindFor,
} from "@/lib/trust";
import { PremiumCategoryIcon } from "@/lib/categoryIcons";
import {
    selectionToIds, selectionNames, selectionCoords,
    fetchSelectionById, resolveLegacySelection,
} from "@/lib/locationSelection";
import { confirmDialog, promptDialog } from "@/lib/appDialog";
import { stashPendingAction } from "@/lib/guestGate";

export default function PostListing() {
    const nav = useNavigate();
    const [searchParams] = useSearchParams();
    const editId = searchParams.get("edit");
    const { user, loading } = useAuth();
    const { t, pickName, pickLabel, lang } = useI18n();
    const { country: ctxCountryCode, openPicker } = useCountry();
    const [step, setStep] = useState(editId ? 2 : 1);
    const [categories, setCategories] = useState([]);
    const [countries, setCountries] = useState([]);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState("");
    const [qualityWarnings, setQualityWarnings] = useState([]);
    const [discovery, setDiscovery] = useState(null);
    const [discoveryBusy, setDiscoveryBusy] = useState(false);
    const previewDiscovery = async () => {
        setDiscoveryBusy(true);
        try {
            const { data } = await api.post("/listings/discovery-preview", {
                title: form.title, description: form.description,
                price: form.price ? Number(form.price) : null,
                category: form.category, city: form.city, district: form.district,
                custom_fields: form.custom_fields || {}, images: form.images || [],
                post_type: form.custom_fields?.post_type || form.post_type || "offer",
            });
            setDiscovery(data || null);
        } catch (e) {
            setErr(formatApiError(e.response?.data?.detail) || tr("تعذر تقييم اكتمال الإعلان"));
        } finally { setDiscoveryBusy(false); }
    };
    // Phase 3 (3D): two-stage journey state.
    const [catQuery, setCatQuery] = useState("");
    const [subQuery, setSubQuery] = useState("");
    const [priceMoreOpen, setPriceMoreOpen] = useState(false);
    const [readinessMoreOpen, setReadinessMoreOpen] = useState(false);
    const [drafts, setDrafts] = useState([]);
    const [draftMeta, setDraftMeta] = useState(null); // {id, version}
    const [draftState, setDraftState] = useState(""); // saving|saved|conflict|error
    const [draftConflict, setDraftConflict] = useState(null);
    const [fieldErrors, setFieldErrors] = useState({});
    const [priceHint, setPriceHint] = useState(null);
    const [priceHintBusy, setPriceHintBusy] = useState(false);
    const [valuationDays, setValuationDays] = useState(null);
    const [locationOpen, setLocationOpen] = useState(false);
    const [contactOpen, setContactOpen] = useState(false);
    const [showPreview, setShowPreview] = useState(false);
    // Phase 3 (3F): AI suggestions are reviewed, never auto-applied.
    const [aiReview, setAiReview] = useState(null);
    const [catSuggestion, setCatSuggestion] = useState(null);
    const publishKeyRef = useRef(null);
    const draftDirtyRef = useRef(false);
    const formRef = useRef(null);
    const stepRef = useRef(step);
    const draftMetaRef = useRef(null);
    const saveChainRef = useRef(Promise.resolve());
    const aiReviewRef = useRef(null);
    const originalCfRef = useRef(null); // edit: stored custom_fields snapshot
    const listingFormRef = useRef(null); // edit: live listing form (discard target)
    const hydratedRef = useRef(false);
    const startedRef = useRef(false);
    const prevGeneratedDescRef = useRef("");
    const funnel = (event, categoryKey) => trackEvent(event, {
        category: categoryKey || formRef.current?.category || undefined,
        country_code: activeCountryCode || undefined,
    });
    const lastCategory = (() => {
        try { return JSON.parse(localStorage.getItem("hp_last_category") || "null"); }
        catch (_) { return null; }
    })();
    const [form, setForm] = useState({
        category: "",
        subcategory: "",
        title: "",
        description: "",
        price: "",
        currency: "", // from market country, never hard-coded
        custom_fields: {},
        images: [],
        videos: [],
        city: "",
        district: "",
        location: {},  // { adm1: {id,name}, adm2: {id,name}, adm3: {id,name}, city: {id,name} } — Geonames-backed
        lat: null,
        lng: null,
        show_phone: true,
        contact_phone: "",
        contact_phone_source: "account",
        // Batch 4: mandatory defect declaration (autosaves with the
        // draft). IMEI/VIN are publish-time only — separate state
        // below, never in form/draft/local snapshot.
        defects_declaration: null,
        // Final sweep A: listing mode blocks (draft-safe, no PII).
        listing_mode: "standard",
        barter: null,
        rental_terms: null,
        short_video: null,
        min_offer_amount: "",
        min_offer_visibility: "public",
    });
    const [identifierValue, setIdentifierValue] = useState("");
    const [identifierClear, setIdentifierClear] = useState(false);
    const [existingIdentifiers, setExistingIdentifiers] = useState(null);
    const originalDisclosureRef = useRef(null);

    useEffect(() => {
        if (!loading && !user) { stashPendingAction(window.localStorage, "publish", {}); nav(`/login?returnTo=${encodeURIComponent(`/post${window.location.search || ""}`)}`); }
    }, [loading, user, nav]);

    useEffect(() => {
        api.get("/meta/categories", { params: { lang } })
            .then(({ data }) => setCategories(Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : [])))
            .catch(() => { setCategories([]); setErr(tr("تعذر تحميل الفئات")); });
        api.get("/meta/countries")
            .then(({ data }) => setCountries(Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : [])))
            .catch(() => { setCountries([]); setErr(tr("تعذر تحميل الدول")); });
    }, [lang, ctxCountryCode]); // dialect labels: refetch on country switch

    // Derived values must be computed BEFORE any useEffect that depends on them
    // (otherwise we get a "Cannot access ... before initialization" TDZ error).
    const safeCategories = Array.isArray(categories) ? categories : [];
    const safeCountries = Array.isArray(countries) ? countries : [];
    const cat = safeCategories.find((c) => c.key === form.category);
    const activeCountryCode = (ctxCountryCode || user?.country_code || "").toUpperCase();
    const country = safeCountries.find((c) => c.code === activeCountryCode);
    // Phase 3 (3G): format over a real category (legacy auctions dual-read).
    const listingFormat = form.custom_fields?.is_story ? "story"
        : (form.custom_fields?.is_auction || form.category === "auctions") ? "auction"
        : "standard";
    const isAuction = listingFormat === "auction";
    useEffect(() => { formRef.current = form; }, [form]);
    useEffect(() => { stepRef.current = step; }, [step]);
    useEffect(() => { draftMetaRef.current = draftMeta; }, [draftMeta]);
    useEffect(() => { aiReviewRef.current = aiReview; }, [aiReview]);
    useEffect(() => {
        if (!user || startedRef.current) return;
        startedRef.current = true;
        trackEvent("posting_started", { country_code: activeCountryCode || undefined });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user]);

    // Arabic-normalized category search (dialect synonyms included):
    // dialect synonyms find the category across countries. // i18n-data: comment
    const normAr = (v) => String(v || "").toLowerCase()
        .replace(/[ً-ٰٟ]/g, "").replace(/[إأآ]/g, "ا") // i18n-data: Arabic normalization
        .replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/ؤ/g, "و") // i18n-data: Arabic normalization
        .replace(/ئ/g, "ي").replace(/ـ/g, "").trim(); // i18n-data: Arabic normalization
    const nodeHaystack = (node) => normAr([
        node?.name, node?.name_ar, node?.name_en, node?.key,
        ...(node?.search_synonyms_ar || []),
        ...Object.values(node?.label_ar_by_country || {}),
    ].filter(Boolean).join(" "));
    const catSearchResults = (() => {
        const q = normAr(catQuery);
        if (q.length < 2) return [];
        const out = [];
        for (const c of safeCategories) {
            if (["auctions", "all"].includes(c.key)) continue; // format, not a category
            if (nodeHaystack(c).includes(q)) out.push({ cat: c, sub: null });
            for (const sub of c.subcategories || []) {
                if (nodeHaystack(sub).includes(q)) out.push({ cat: c, sub });
            }
        }
        return out.slice(0, 24);
    })();

    // Category change (closure items 1/12): preserve every compatible
    // typed field + media/location/contact/title/price; confirm with the
    // dropped-field list only when something would actually be lost.
    const chooseCategory = async (categoryKey, subcategoryKey = "", extraFields = {}, opts = {}) => {
        const current = formRef.current || form;
        const { fields: kept, dropped } = preserveCompatibleFields({
            categories: safeCategories, categoryKey, subcategoryKey,
            customFields: current.custom_fields || {},
        });
        if (dropped.length && current.category && current.category !== categoryKey
            && !opts.skipConfirm) {
            const labels = droppedFieldLabels(dropped, safeCategories, pickLabel);
            const ok = await confirmDialog(
                `${tr("تغيير الفئة سيحذف هذه الحقول غير المتوافقة:")} ${labels.join("، ")}\n${tr("سيتم الاحتفاظ بالصور والموقع والتواصل وبقية الحقول. متابعة؟")}`);
            if (!ok) return false;
        }
        const mirror = { services: "service_type", livestock: "animal_type", realestate: "property_type" }[categoryKey];
        const cf = { ...kept, ...extraFields };
        if (mirror && subcategoryKey) cf[mirror] = subcategoryKey;
        // Jobs (4J-1): subcategory is the professional sector; intent is
        // post_type only. Legacy intent-subcategories map to general.
        if (categoryKey === "jobs" && ["job_offer", "job_seeker"].includes(subcategoryKey)) {
            subcategoryKey = "general_jobs";
        }
        if (categoryKey === "cars" && !cf.seller_type) {
            cf.seller_type = sellerTypeDefault(user);
        }
        if (cf.is_auction && !cf.auction_duration && !cf.end_date) {
            cf.auction_duration = "7_days";
        }
        setForm((f) => ({ ...f, category: categoryKey, subcategory: subcategoryKey, custom_fields: cf }));
        try {
            localStorage.setItem("hp_last_category",
                JSON.stringify({ category: categoryKey, subcategory: subcategoryKey }));
        } catch (_) { /* storage unavailable */ }
        funnel("posting_category_selected", categoryKey);
        if (!opts.stayStage1) setStep(2);
        return true;
    };

    const localDraftKey = user?.id
        ? `hp_post_draft:${user.id}:${activeCountryCode || "SA"}:${editId ? `edit:${editId}` : "create"}`
        : null;

    // Load existing listing for editing; an edit draft (server first,
    // then the local snapshot) resumes OVER the live listing (item 2).
    useEffect(() => {
        if (!editId || !user?.id) return;
        let alive = true;
        (async () => {
            try {
                const [{ data }, draftsRes] = await Promise.all([
                    api.get(`/listings/${editId}`),
                    api.get("/users/me/listing-drafts").catch(() => ({ data: { drafts: [] } })),
                ]);
                if (!alive) return;
                const listingForm = {
                    category: data.category || "",
                    subcategory: data.subcategory || "",
                    title: data.title || "",
                    description: data.description || "",
                    price: data.price?.toString() || "",
                    currency: data.currency || "",
                    custom_fields: data.custom_fields || {},
                    images: data.images || [],
                    videos: data.videos || [],
                    city: data.city || "",
                    district: data.district || "",
                    location: {},
                    lat: data.lat ?? null,
                    lng: data.lng ?? null,
                    show_phone: data.show_phone !== false,
                    // Source from the stored source, not number presence;
                    // show_phone=false never erases a custom number.
                    contact_phone: data.contact_phone || "",
                    contact_phone_source: data.contact_phone_source
                        || (data.contact_phone ? "custom" : "account"),
                    defects_declaration: ["none_declared", "has_defects"]
                        .includes(data.disclosure?.status)
                        ? { status: data.disclosure.status,
                            items: data.disclosure.items || [] }
                        : null,
                    listing_mode: data.listing_mode || "standard",
                    barter: data.barter || null,
                    rental_terms: data.rental_terms || null,
                    short_video: data.short_video || null,
                    min_offer_amount: data.min_offer_amount ?? "",
                    min_offer_visibility:
                        data.min_offer_visibility || "public",
                };
                setExistingIdentifiers(data.identifiers || null);
                originalDisclosureRef.current = {
                    category: data.category || "",
                    subcategory: data.subcategory || "",
                    answered: Boolean(listingForm.defects_declaration),
                };
                listingFormRef.current = listingForm;
                originalCfRef.current = { ...(data.custom_fields || {}) };
                setEditCountry((data.country_code || "").toUpperCase() || null);
                if (data.lat && data.lng) pinManualRef.current = true;
                const editDraft = (draftsRes.data?.drafts || [])
                    .find((d) => d.kind === "edit" && String(d.listing_id) === String(editId));
                let local = null;
                try {
                    local = JSON.parse(localStorage.getItem(
                        `hp_post_draft:${user.id}:${(data.country_code || activeCountryCode || "SA").toUpperCase()}:edit:${editId}`) || "null");
                } catch (_) { /* storage unavailable */ }
                if (editDraft) {
                    applyDraft(editDraft, listingForm);
                } else if (local?.form && isMeaningfulDraft(local.form)) {
                    setForm({ ...listingForm, ...local.form });
                    if (local.meta) { setDraftMeta(local.meta); draftMetaRef.current = local.meta; }
                    publishKeyRef.current = local.publishKey || null;
                    if (local.aiReview) setAiReview(local.aiReview);
                    setDraftState("saved");
                    funnel("draft_resumed", local.form.category);
                } else {
                    setForm(listingForm);
                }
                hydratedRef.current = true;
                const storedId = data.location_id || data.district_id
                    || data.city_id || data.region_id;
                const cc = (data.country_code || activeCountryCode || "SA").toUpperCase();
                const preselect = storedId
                    ? fetchSelectionById(storedId, cc, lang)
                    : resolveLegacySelection(cc, data.city, data.district, lang);
                preselect.then((selection) => {
                    if (selection && Object.keys(selection).length) {
                        setForm((f) => (Object.keys(f.location || {}).length
                            ? f : { ...f, location: selection }));
                    }
                }).catch(() => {});
            } catch (_) { if (alive) toast.error(tr("تعذر تحميل الإعلان")); }
        })();
        return () => { alive = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editId, user?.id]);

    // Edit flow: display pre-Phase-1 listings as stable taxonomy values.
    // The legacy map (category/subcategory/field-key/Arabic-value aliases)
    // comes from the backend; normalization runs once categories + the
    // listing + the map are all loaded.
    const [legacyMap, setLegacyMap] = useState(null);
    const legacyNormalizedRef = useRef(false);
    useEffect(() => {
        if (!editId) return;
        api.get("/meta/taxonomy-legacy-map")
            .then(({ data }) => setLegacyMap(data))
            .catch(() => setLegacyMap({}));
    }, [editId]);

    useEffect(() => {
        if (!editId || !legacyMap || !safeCategories.length || !form.category) return;
        if (legacyNormalizedRef.current) return;
        legacyNormalizedRef.current = true;
        const subHit = legacyMap.subcategory_migration?.[`${form.category}.${form.subcategory}`];
        const nextCategory = subHit?.category
            || legacyMap.category_migration?.[form.category]
            || form.category;
        const nextCat = safeCategories.find((c) => c.key === nextCategory);
        let nextSubcategory = subHit?.subcategory || form.subcategory || "";
        if (nextCat && nextSubcategory
            && !nextCat.subcategories?.some((sub) => sub.key === nextSubcategory)) {
            nextSubcategory = "";
        }
        const fieldKeys = new Set((nextCat?.fields || []).map((f) => f.key));
        const mapValue = (fieldKey, value) => {
            const aliases = legacyMap.value_aliases?.[fieldKey] || {};
            const one = (v) => {
                if (typeof v !== "string") return v;
                if (aliases[v] !== undefined) return aliases[v];
                const field = nextCat?.fields?.find((f) => f.key === fieldKey);
                const detail = field?.options_detail?.find((d) => d.label_ar === v);
                return detail ? detail.key : v;
            };
            return Array.isArray(value) ? value.map(one) : one(value);
        };
        const nextFields = { ...(subHit?.extra_fields || {}) };
        for (const [key, value] of Object.entries(form.custom_fields || {})) {
            const aliasTarget = legacyMap.field_key_aliases?.[key];
            const targetKey = aliasTarget && fieldKeys.has(aliasTarget) ? aliasTarget : key;
            if (nextFields[targetKey] !== undefined && targetKey !== key) continue;
            nextFields[targetKey] = mapValue(targetKey, value);
        }
        setForm((f) => ({
            ...f,
            category: nextCategory,
            subcategory: nextSubcategory,
            custom_fields: nextFields,
        }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editId, legacyMap, categories, form.category]);

    // Create defaults (item 18): last contact wins over profile
    // show_phone; profile city prefilled; a local snapshot resumes.
    useEffect(() => {
        if (editId || !user?.id || hydratedRef.current) return;
        hydratedRef.current = true;
        let local = null;
        try { local = JSON.parse(localStorage.getItem(localDraftKey) || "null"); } catch (_) {}
        if (local?.form && isMeaningfulDraft(local.form)) {
            setForm((f) => ({ ...f, ...local.form }));
            if (local.meta) { setDraftMeta(local.meta); draftMetaRef.current = local.meta; }
            publishKeyRef.current = local.publishKey || null;
            if (local.aiReview) setAiReview(local.aiReview);
            if (local.step === 2 || local.form.category) setStep(2);
            setDraftState("saved");
            funnel("draft_resumed", local.form.category);
            return;
        }
        let lastContact = null;
        try { lastContact = JSON.parse(localStorage.getItem("hp_last_contact") || "null"); } catch (_) {}
        setForm((f) => ({
            ...f,
            city: f.city || user.city || "",
            show_phone: typeof lastContact?.show_phone === "boolean"
                ? lastContact.show_phone
                : (typeof user.show_phone === "boolean" ? user.show_phone : f.show_phone),
            contact_phone_source: lastContact?.contact_phone_source
                || (user.phone_verified ? "account" : f.contact_phone_source),
            contact_phone: lastContact?.contact_phone || f.contact_phone || "",
        }));
        if (!user?.city) return;
        const cc = (user.country_code || activeCountryCode || "").toUpperCase();
        if (!cc) return;
        const storedId = user.location_id || user.city_id;
        const preselect = storedId
            ? fetchSelectionById(storedId, cc, lang)
            : resolveLegacySelection(cc, user.city, "", lang);
        preselect.then((selection) => {
            if (selection && Object.keys(selection).length) {
                setForm((f) => (Object.keys(f.location || {}).length
                    ? f : { ...f, location: selection, ...selectionNames(selection) }));
            }
        }).catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user?.id, editId]);

    // Keep a new listing's display currency aligned with the selected market.
    // Existing listings retain their stored value and can only be edited after
    // the user switches back to that listing's country.
    useEffect(() => {
        if (editId || !country?.currency) return;
        setForm((f) => f.currency === country.currency ? f : ({ ...f, currency: country.currency }));
    }, [country?.currency, editId]);

    // Country switch resets the location picker: a selection from the
    // previous market can never be posted in the new one. Edits keep the
    // listing's own country (the server forbids cross-country moves).
    const prevCountryRef = useRef("");
    useEffect(() => {
        if (!activeCountryCode) return;
        const prev = prevCountryRef.current;
        prevCountryRef.current = activeCountryCode;
        if (editId || !prev || prev === activeCountryCode) return;
        pinManualRef.current = false;
        setDraftMeta(null); draftMetaRef.current = null;
        setDraftConflict(null); setDraftState("");
        publishKeyRef.current = null;
        // Drafts are country-scoped: carrying the in-memory form into
        // the new market autosaves it under the new country's draft key
        // (clobbering that market's saved draft) and silently re-prices
        // the same amount in the new currency. Resume the new market's
        // own local draft, or start clean like mobile hydration does.
        let local = null;
        try {
            local = JSON.parse(localStorage.getItem(
                `hp_post_draft:${user?.id}:${activeCountryCode}:create`) || "null");
        } catch (_) { /* storage unavailable */ }
        if (local?.form && isMeaningfulDraft(local.form)) {
            setForm((f) => ({ ...f, ...local.form }));
            if (local.meta) { setDraftMeta(local.meta); draftMetaRef.current = local.meta; }
            publishKeyRef.current = local.publishKey || null;
            setStep(local.step === 2 || local.form.category ? 2 : 1);
            setDraftState("saved");
        } else {
            setForm((f) => ({
                ...f, category: "", subcategory: "", title: "",
                description: "", price: "", custom_fields: {},
                images: [], videos: [], city: "", district: "",
                location: {}, lat: null, lng: null,
                defects_declaration: null, listing_mode: "standard",
                barter: null, rental_terms: null, short_video: null,
                min_offer_amount: "",
            }));
            setStep(1);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeCountryCode, editId]);

    // Auto-suggest category from the title (keyword match + AI fallback).
    // Runs only when no category yet. Debounced.
    useEffect(() => {
        if (form.category) return;
        if (!form.title || form.title.trim().length < 4) return;
        const titleNorm = form.title.toLowerCase();
        const KEYWORDS = {
            cars: ["سيارة", "سياره", "كامري", "كرولا", "هوندا", "تويوتا", "نيسان", "بي ام", "بمب", "مرسيدس", "لكزس", "هيونداي", "كيا", "فورد", "car", "toyota", "honda", "bmw"],
            realestate: ["شقة", "فيلا", "أرض", "ارض", "بيت", "منزل", "عمارة", "محل", "مكتب", "إيجار", "للإيجار", "تمليك", "للبيع شقة", "دور", "استراحة"], // i18n-data: title keyword matching
            phones: ["ايفون", "آيفون", "iphone", "سامسونج", "samsung", "هواوي", "huawei", "شاومي", "xiaomi", "ساعة ذكية", "smart watch", "تابلت", "tablet", "ايباد", "ipad", "جوال", "موبايل", "هاتف"],
            electronics: ["لاب توب", "لابتوب", "laptop", "تلفزيون", "tv", "كمبيوتر", "سماعة", "بلايستيشن", "playstation", "اكس بوكس", "xbox", "شاشة", "مكيف", "ثلاجة", "غسالة"],
            furniture: ["كنبة", "كنب", "كرسي", "طاولة", "غرفة نوم", "سرير", "ديكور", "مفروشات", "ستارة", "خزانة"],
            personal: ["ثوب", "عباية", "حذاء", "ملابس", "حقيبة", "شنطة", "جزمة", "فستان", "قميص", "بنطلون"], // i18n-data: title keyword matching
            jobs: ["وظيفة", "موظف", "موظفة", "للعمل", "للتوظيف", "مطلوب موظف", "مطلوب عامل"],
            services: ["خدمة", "تركيب", "صيانة", "نقل عفش", "تنظيف", "سباك", "كهربائي", "دهان", "نجار"],
            livestock: ["قطة", "قط ", "كلب", "كلاب", "طيور", "عصافير", "ببغاء", "اسماك", "أسماك", "هامستر", "أرنب"], // i18n-data: title keyword matching
            beauty_health: ["عطر", "عطور", "مكياج", "كريم", "سيروم", "مكمل", "vitamin", "فيتامين", "perfume"],
            food: ["عسل", "تمر", "حلويات", "كيك", "أكل منزلي", "اكل منزلي", "مخبوزات", "بقالة"],
            equipment: ["لودر", "حفار", "شيول", "كرين", "خلاطة", "جرار", "مولد", "شاحنة", "تريلا", "ديانة"],
            books: ["كتاب", "كتب", "رواية", "كورس", "دورة", "مذكرة", "ملخص"], // i18n-data: title keyword matching
            tickets_events: ["تذاكر", "تذكرة", "حفل", "حفلة", "مباراة", "concert"],
            sports: ["دراجة", "سيكل", "جيم", "كرة", "كرسي رياضي", "تخييم", "هوب"],
            kids: ["مهد", "عربة اطفال", "كرسي سيارة", "حفاضات", "حفاظات", "العاب اطفال", "ألعاب أطفال", "لعبة طفل"],
            games: ["بلايستيشن", "ps5", "ps4", "xbox", "نينتندو", "ألعاب فيديو", "لعبة"],
            garden: ["نخلة", "ورد", "نبات", "بذور", "تربة", "سماد"],
            business: ["مشروع", "محل للبيع", "تنازل", "خلو", "شراكة"],
        };
        for (const [k, words] of Object.entries(KEYWORDS)) {
            if (words.some((w) => titleNorm.includes(w))) {
                const exists = categories.find((c) => c.key === k);
                if (exists) {
                    setCatSuggestion((prev) => prev?.category === k ? prev
                        : { category: k, subcategory: "", confidence: null });
                    return;
                }
            }
        }
        // No keyword match — fall back to AI suggestion (debounced).
        const tid = setTimeout(async () => {
            try {
                const { data } = await api.post("/ai/suggest-category", { title: form.title.trim() });
                if (!data?.category) return;
                if (categories.find((c) => c.key === data.category)) {
                    setCatSuggestion({ category: data.category,
                        subcategory: data.subcategory || "",
                        confidence: data.confidence ?? null });
                }
            } catch (_) { /* ignore — best-effort autofill */ }
        }, 1200);
        return () => clearTimeout(tid);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [form.title]);

    // ===== Upload pipeline (parallel + client compression + per-file progress) =====
    // OLX-grade: each picked file is compressed to ~1.6MB max, 1920px max
    // dimension, then uploaded in parallel via XHR so we can report progress.
    // Heavy lifting (Canvas + WebP encode) is done by browser-image-compression
    // which itself uses a Web Worker — keeps the UI buttery while images upload.
    //
    // Limits (enforced client-side, mirrored by backend):
    //   • image: ≤ 15 MB raw, compresses to ~1.5 MB / 1920px
    //   • video: ≤ 60 MB raw, max 60s recommended
    const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
    const MAX_VIDEO_BYTES = 60 * 1024 * 1024;
    const MAX_MODEL_BYTES = 80 * 1024 * 1024;
    const [uploads, setUploads] = useState([]); // [{ id, name, type, progress, status, url, error }]

    // Unified dual storage: one upload to our backend, which writes
    // Cloudinary + R2 replicas (or overflows on quota) and returns
    // the primary URL.  XHR keeps per-file progress.
    const xhrUpload = (file, resourceType, onProgress, folder = "listings") =>
        new Promise((resolve, reject) => {
            const fd = new FormData();
            fd.append("file", file);
            fd.append("folder", folder);
            fd.append("resource_type", resourceType);
            const xhr = new XMLHttpRequest();
            xhr.open("POST", `${API_BASE}/media/upload`);
            const token = tokenStore.getAccess();
            if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
            xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
            xhr.onload = () => {
                try {
                    const out = JSON.parse(xhr.responseText);
                    if (xhr.status >= 400 || !out.url) reject(new Error(out.detail || "upload_failed"));
                    else resolve(out);
                } catch (err) { reject(err); }
            };
            xhr.onerror = () => reject(new Error("network"));
            xhr.send(fd);
        });

    const uploadImage = async (file, onProgress, onThumb) => {
        if (file.size > MAX_IMAGE_BYTES) throw new Error(tr("الصورة أكبر من 15 ميجابايت"));
        // Client-side compression (mediaCompression): max 1600px
        // WebP q0.8 + 400px thumbnail, JPEG fallback, EXIF stripped
        // by re-encode, small WebP skipped, original on failure.
        // Pre-generated sizes keep us off Cloudflare Image
        // Transformations (per-unique-image cost) on free R2.
        const { file: compressed, thumbFile, error } =
            await compressImageFile(file);
        if (!compressed) {
            throw new Error(tr("تعذر قراءة الصورة، جرّب صورة أخرى"));
        }
        const out = await xhrUpload(compressed, "image", onProgress);
        if (thumbFile && onThumb) {
            try {
                const thumb = await xhrUpload(thumbFile, "image",
                    () => {}, "listings-thumbs");
                if (thumb.url) onThumb(thumb.url);
            } catch (_) { /* thumbnail is best-effort */ }
        }
        return out.url;
    };

    const uploadVideo = async (file, onProgress, onPoster) => {
        if (file.size > MAX_VIDEO_BYTES) throw new Error(tr("الفيديو أكبر من 60 ميجابايت"));
        // No client transcode: validate duration, capture a
        // compressed poster frame, upload the original as-is.
        const { posterFile, duration } = await captureVideoPoster(file);
        const check = validateVideo({ size: file.size, duration });
        if (!check.ok) throw new Error(tr("الفيديو أكبر من 60 ميجابايت"));
        const out = await xhrUpload(file, "video", onProgress);
        if (posterFile && onPoster) {
            try {
                const poster = await xhrUpload(posterFile, "image",
                    () => {}, "listings-posters");
                if (poster.url) onPoster(poster.url);
            } catch (_) { /* poster is best-effort */ }
        }
        return out.url;
    };

    const uploadModel3D = async (file, onProgress) => {
        if (file.size > MAX_MODEL_BYTES) throw new Error(tr("ملف 3D أكبر من 80 ميجابايت"));
        const out = await xhrUpload(file, "raw", onProgress);
        return out.url;
    };

    const onFiles = async (files, type = "image") => {
        setErr("");
        const arr = Array.from(files);
        if (!arr.length) return;
        // Seed the progress tracker so the UI shows all files at 0% immediately.
        const seeds = arr.map((f, i) => ({
            id: `${Date.now()}-${i}`,
            name: f.name,
            type,
            progress: 0,
            status: "uploading",
            url: null,
            error: null,
            file: f,
        }));
        setUploads((u) => [...u, ...seeds]);
        setBusy(true);
        // Parallel — Promise.all so 5 photos go in 5 lanes, not one after another.
        const results = await Promise.all(seeds.map(async (seed, idx) => {
            const file = arr[idx];
            const setProg = (p) => setUploads((u) => u.map((it) => it.id === seed.id ? { ...it, progress: p } : it));
            try {
                const collect = (key) => (extraUrl) => setForm((f) => ({
                    ...f,
                    custom_fields: { ...f.custom_fields,
                        [key]: [...(f.custom_fields?.[key] || []),
                            extraUrl] },
                }));
                const url = type === "image"
                    ? await uploadImage(file, setProg,
                        collect("image_thumbnails"))
                    : type === "video" ? await uploadVideo(file, setProg,
                        collect("video_posters"))
                    : await uploadModel3D(file, setProg);
                setUploads((u) => u.map((it) => it.id === seed.id ? { ...it, progress: 100, status: "done", url } : it));
                return url;
            } catch (e) {
                setUploads((u) => u.map((it) => it.id === seed.id ? { ...it, status: "error", error: e?.message || "failed" } : it));
                return null;
            }
        }));
        const okUrls = results.filter(Boolean);
        if (okUrls.length) {
            funnel("posting_media_added");
            setForm((f) => type === "model"
                ? { ...f, custom_fields: { ...f.custom_fields, model_3d_url: okUrls[0] } }
                : { ...f, [type === "image" ? "images" : "videos"]: [...f[type === "image" ? "images" : "videos"], ...okUrls] });
        }
        if (okUrls.length !== arr.length) {
            setErr(tr("بعض الملفات فشل رفعها"));
        }
        setBusy(false);
        // Auto-clear completed entries after 2.5s so the row list doesn't grow.
        setTimeout(() => {
            setUploads((u) => u.filter((it) => it.status === "uploading" || it.status === "error"));
        }, 2500);
    };


    const retryUpload = (upload) => {
        if (!upload?.file) return;
        setUploads((u) => u.filter((it) => it.id !== upload.id));
        onFiles([upload.file], upload.type);
    };
    const moveImage = (index, dir) => setForm((f) => {
        const images = [...f.images];
        const target = index + dir;
        if (target < 0 || target >= images.length) return f;
        [images[index], images[target]] = [images[target], images[index]];
        return { ...f, images };
    });
    const makeCover = (index) => setForm((f) => {
        const images = [...f.images];
        const [picked] = images.splice(index, 1);
        return { ...f, images: [picked, ...images] };
    });

    // Inline validation (design §10): errors keyed by field, first error
    // focused on publish. Required taxonomy fields mirror the server rule.
    const collectErrors = () => {
        const errors = {};
        const cf = form.custom_fields || {};
        const mode = priceModeOf(form);
        if (!form.category) errors.category = tr("اختر الفئة");
        if (["jobs", "services"].includes(form.category) && !cf.post_type) {
            errors.intent = tr("اختر نية النشر أولًا");
        } else if (cat?.subcategories?.length
            && !form.subcategory && !cf.is_story) {
            errors.subcategory = tr("اختر الفئة الفرعية");
        }
        if (!form.title || form.title.trim().length < 4) errors.title = tr("أدخل عنوانًا من 4 أحرف على الأقل");
        else if (form.title.length > 120) errors.title = tr("العنوان طويل جدًا (120 حرفًا كحد أقصى)");
        if (!form.description || form.description.trim().length < 5) errors.description = tr("أدخل وصفًا من 5 أحرف على الأقل");
        // Draft sanitize truncates at 4000 silently; block instead of
        // losing the tail of a long description without telling the user.
        else if (form.description.length > 4000) errors.description = tr("الوصف طويل جدًا (4000 حرف كحد أقصى)");
        if (!form.city) errors.city = tr("اختر المدينة");
        if (cf.is_story && !(form.videos || []).length) {
            errors.media = tr("الستوري يحتاج فيديو");
        }
        if (isAuction) {
            if (!(parseFloat(form.price) > 0)) errors.price = tr("أدخل سعر البداية");
            const start = parseFloat(form.price) || 0;
            const inc = parseFloat(cf.min_increment);
            if (cf.min_increment && !(inc > 0)) {
                errors.cf_min_increment = tr("أقل زيادة يجب أن تكون أكبر من صفر");
            }
            const buyNow = parseFloat(cf.buy_now_price);
            if (buyNow && start && buyNow <= start) {
                errors.cf_buy_now_price = tr("سعر «اشتر الآن» يجب أن يكون أعلى من سعر البداية");
            }
            const reserve = parseFloat(cf.reserve_price);
            if (reserve && start && reserve < start) {
                errors.cf_reserve_price = tr("السعر الاحتياطي لا يقل عن سعر البداية");
            }
            if (cf.auction_duration === "custom_date") {
                const end = cf.end_date ? new Date(cf.end_date) : null;
                if (!end || Number.isNaN(end.getTime()) || end.getTime() <= Date.now()) {
                    errors.cf_end_date = tr("اختر تاريخ انتهاء في المستقبل");
                }
            }
        } else if (form.category === "jobs") {
            const min = parseFloat(cf.salary_min);
            const max = parseFloat(cf.salary_max);
            if ((cf.salary_min && !(min > 0)) || (cf.salary_max && !(max > 0))) {
                errors.cf_salary_min = tr("أدخل راتبًا صحيحًا أكبر من صفر");
            } else if (min > 0 && max > 0 && max < min) {
                errors.cf_salary_max = tr("الحد الأعلى للراتب لا يقل عن الحد الأدنى");
            }
        } else if (form.category === "services") {
            if (mode !== "negotiable" && mode !== "on_request" && !(parseFloat(cf.rate) > 0)) {
                errors.cf_rate = tr("أدخل الأجر أو اختر قابل للتفاوض");
            }
        } else if (form.category && ["fixed", "negotiable"].includes(mode)
            && !(parseFloat(form.price) > 0)) {
            // Empty price is never silently negotiable (closure item 5).
            errors.price = tr("أدخل السعر أو اختر عند التواصل");
        }
        // Taxonomy required: every missing field gets its own inline
        // error. Edit is exempt only for fields unchanged from the
        // stored listing (quality warning instead, item 20).
        const warnings = [];
        if (cat && form.category !== "auctions" && !cf.is_story) {
            const missing = missingRequiredFields(cat, form.subcategory, cf,
                ["post_type", "negotiable", "min_increment", "starting_bid", "end_date"]);
            for (const f of missing) {
                const unchanged = editId && originalCfRef.current
                    && String(originalCfRef.current[f.key] ?? "") === String(cf[f.key] ?? "");
                if (unchanged) warnings.push(pickLabel(f));
                else errors[`cf_${f.key}`] = `${tr("حقل مطلوب:")} ${pickLabel(f)}`;
            }
        }
        setQualityWarnings(warnings);
        if (form.show_phone && form.contact_phone_source === "custom") {
            if ((form.contact_phone || "").replace(/\D/g, "").length < 6) {
                errors.contact_phone = tr("أدخل رقم تواصل صحيحًا أو اختر رقم حسابي");
            }
        }
        // Batch 4: mandatory defect declaration. Legacy edits are
        // grandfathered by the backend for unrelated changes, so the
        // client only blocks when the backend would 422: create,
        // moving into a required category/subcategory, or a started
        // but incomplete answer.
        const declRequired = disclosureRequired(form.category,
            form.subcategory, cf.post_type || form.post_type);
        const orig = originalDisclosureRef.current;
        const legacyGrandfathered = Boolean(editId && orig
            && !orig.answered
            && orig.category === form.category
            && orig.subcategory === form.subcategory
            && !form.defects_declaration?.status);
        const declErr = declarationError(form.defects_declaration,
            declRequired && !legacyGrandfathered);
        if (declErr) errors.disclosure = tr(declErr);
        return errors;
    };
    const focusFirstError = (errors) => {
        const order = ["category", "intent", "subcategory", "price", "title",
            "description", "city", "media", "contact_phone"];
        const key = order.find((k) => errors[k])
            || Object.keys(errors).find((k) => k.startsWith("cf_"));
        if (!key) return;
        if (["category", "intent", "subcategory"].includes(key)) setStep(1);
        if (key === "city") setLocationOpen(true);
        if (key === "contact_phone") setContactOpen(true);
        const testid = { category: "category-search", intent: "intent-panel",
            subcategory: "subcategory-panel", price: "post-price",
            title: "post-title", description: "post-description",
            disclosure: "disclosure-field",
            city: "location-summary", media: "media-section",
            contact_phone: "contact-phone-input" }[key]
            || (key.startsWith("cf_") ? `field-${key.slice(3)}` : null);
        setTimeout(() => {
            const el = testid && document.querySelector(`[data-testid="${testid}"]`);
            if (el) {
                el.scrollIntoView({ behavior: "smooth", block: "center" });
                if (typeof el.focus === "function") el.focus({ preventScroll: true });
            }
        }, 80);
    };
    const readiness = (() => {
        const cf = form.custom_fields || {};
        const mode = priceModeOf(form);
        const items = [
            { key: "category", label: tr("الفئة"), done: !!form.category },
            { key: "title", label: t("title"), done: (form.title || "").trim().length >= 4 },
            { key: "description", label: t("description"), done: (form.description || "").trim().length >= 5 },
            { key: "city", label: tr("المدينة"), done: !!form.city },
        ];
        if (["jobs", "services"].includes(form.category)) {
            items.push({ key: "intent", label: tr("نية النشر"), done: !!cf.post_type });
        }
        if (isAuction) {
            items.push({ key: "price", label: tr("سعر البداية"), done: parseFloat(form.price) > 0 });
        } else if (form.category === "jobs") {
            items.push({ key: "price", label: tr("الراتب"), optional: true,
                done: parseFloat(cf.salary_min) > 0 || parseFloat(cf.salary_max) > 0 });
        } else if (form.category === "services") {
            items.push({ key: "price", label: tr("الأجر"), optional: true,
                done: parseFloat(cf.rate) > 0 || mode === "negotiable" });
        } else if (form.category) {
            items.push({ key: "price", label: t("price"),
                done: mode === "free" || mode === "on_request" || parseFloat(form.price) > 0 });
        }
        if (cat && form.category !== "auctions" && !cf.is_story) {
            const req = visibleFields(cat, form.subcategory, cf)
                .filter((f) => f.required && f.derive_from !== "experience"
                    && !["post_type", "negotiable"].includes(f.key));
            const filled = req.filter((f) => {
                const v = cf[f.key];
                return v !== undefined && v !== null && v !== ""
                    && !(Array.isArray(v) && !v.length);
            }).length;
            items.push({ key: "fields", label: tr("المواصفات المطلوبة"),
                done: filled >= req.length, detail: `${filled}/${req.length}` });
        }
        if (disclosureRequired(form.category, form.subcategory,
            cf.post_type || form.post_type)) {
            items.push({ key: "disclosure",
                label: tr("الإفصاح عن العيوب"),
                done: !declarationError(form.defects_declaration, true) });
        }
        // Visibility-score facts folded in as quality items (item 8).
        items.push({ key: "media", label: tr("الصور والفيديو"),
            done: (form.images || []).length + (form.videos || []).length > 0, optional: true });
        items.push({ key: "descriptive_title", label: tr("عنوان وصفي"),
            done: (form.title || "").trim().length >= 12, optional: true });
        items.push({ key: "contact", label: tr("وسيلة التواصل"), optional: true,
            done: !form.show_phone || form.contact_phone_source === "account"
                || (form.contact_phone || "").replace(/\D/g, "").length >= 6 });
        return items;
    })();

    const buildDraftPayload = (snapshotForm, snapshotStep) => {
        const f = snapshotForm || formRef.current || form;
        const submitFields = { ...(f.custom_fields || {}) };
        const format = submitFields.is_story ? "story"
            : (submitFields.is_auction || f.category === "auctions") ? "auction" : "standard";
        if (format === "auction") {
            if (f.price) submitFields.starting_bid = parseFloat(f.price);
            else delete submitFields.starting_bid;
            delete submitFields.starting_price;
            if (submitFields.min_increment) submitFields.bid_increment = submitFields.min_increment;
            if (!submitFields.auction_duration && !submitFields.end_date) {
                submitFields.auction_duration = "7_days";
            }
            if (submitFields.auction_duration && submitFields.auction_duration !== "custom_date") {
                delete submitFields.end_date;
            }
            delete submitFields.end_time; // no stale end copy
            delete submitFields.negotiable;
            delete submitFields.price_mode;
        }
        // Identifiers are publish-time only: never autosave a full
        // VIN/IMEI typed into a spec field into the draft.
        delete submitFields.vin;
        delete submitFields.imei;
        if (f.category === "jobs") {
            // One title: job_title mirrors the listing title; salary
            // currency is the market currency, never asked.
            if ((f.title || "").trim()) submitFields.job_title = f.title.trim();
            if (country?.currency) submitFields.salary_currency = country.currency;
        }
        delete submitFields.salary_range;
        delete submitFields.expected_salary;
        delete submitFields.requirements;
        if (submitFields.pricing_type === "negotiable") {
            submitFields.price_mode = "negotiable";
            delete submitFields.pricing_type;
        }
        const mode = priceModeOf(f);
        const price = mode === "free" ? 0
            : mode === "on_request" ? null
            : (f.price ? parseFloat(f.price) : null);
        return {
            title: f.title || "", description: f.description || "",
            price, currency: country?.currency || f.currency || undefined,
            category: f.category || "", subcategory: f.subcategory || "",
            custom_fields: submitFields,
            images: f.images || [], videos: f.videos || [],
            ...selectionToIds(f.location),
            ...(Object.keys(f.location || {}).length
                ? selectionNames(f.location) : { city: f.city || "", district: f.district || "" }),
            lat: f.lat ?? null, lng: f.lng ?? null,
            show_phone: !!f.show_phone,
            contact_phone: f.contact_phone_source === "custom" ? (f.contact_phone || "") : "",
            contact_phone_source: f.contact_phone_source || "account",
            post_type: f.custom_fields?.post_type || null,
            defects_declaration: f.defects_declaration || null,
            listing_mode: f.listing_mode || "standard",
            barter: f.listing_mode === "barter" ? (f.barter || null) : null,
            rental_terms: f.listing_mode === "rental"
                ? (f.rental_terms || null) : null,
            short_video: f.short_video?.enabled ? f.short_video : null,
            min_offer_amount: f.listing_mode === "standard"
                && f.min_offer_amount !== ""
                && f.min_offer_amount != null
                ? Number(f.min_offer_amount) : null,
            min_offer_visibility: f.min_offer_visibility || "public",
            listing_format: format,
            step: String(snapshotStep ?? stepRef.current),
            ai_state: {
                publish_key: publishKeyRef.current || null,
                ai_review: aiReviewRef.current || null,
                web: {
                    contact_phone: f.contact_phone || "",
                    contact_phone_source: f.contact_phone_source || "account",
                    location: f.location || {},
                },
            },
        };
    };

    // Serialized autosave chain: concurrent PUTs against the same
    // base_version are impossible; each run reads the latest refs.
    const persistDraft = (opts = {}) => {
        const run = async () => {
            const currentForm = formRef.current;
            if (!currentForm || !user?.id) return null;
            if (!draftMetaRef.current?.id && !isMeaningfulDraft(currentForm)
                && !opts.createEvenIfEmpty) return null;
            if (draftState === "conflict" && !opts.force) return null;
            setDraftState("saving");
            try {
                let meta = draftMetaRef.current;
                if (!meta?.id) {
                    const { data } = await api.post("/users/me/listing-drafts", {
                        kind: editId ? "edit" : "create",
                        listing_id: editId || undefined,
                        country_code: activeCountryCode || undefined,
                        payload: buildDraftPayload(currentForm, stepRef.current),
                    });
                    meta = { id: data.id, version: data.version };
                } else {
                    const { data } = await api.put(`/users/me/listing-drafts/${meta.id}`, {
                        payload: buildDraftPayload(currentForm, stepRef.current),
                        base_version: meta.version,
                        force: Boolean(opts.force),
                        country_code: activeCountryCode || undefined,
                    });
                    meta = { id: meta.id, version: data.version };
                }
                draftMetaRef.current = meta;
                setDraftMeta(meta);
                setDraftState("saved");
                draftDirtyRef.current = false;
                funnel("draft_saved", currentForm.category);
                return meta;
            } catch (e) {
                if (e.response?.status === 409 && e.response?.data?.detail?.draft) {
                    setDraftConflict(e.response.data.detail.draft);
                    setDraftState("conflict");
                } else {
                    setDraftState("error");
                    if (opts.throwOnError) throw e;
                }
                return null;
            }
        };
        saveChainRef.current = saveChainRef.current.then(run, run);
        return saveChainRef.current;
    };

    const submit = async () => {
        setErr("");
        const errors = collectErrors();
        setFieldErrors(errors);
        if (Object.keys(errors).length) {
            setErr(tr("أكمل العناصر الناقصة قبل النشر"));
            funnel("posting_validation_error");
            focusFirstError(errors);
            return;
        }
        funnel("posting_publish_attempt");
        setBusy(true);
        try {
            try {
                localStorage.setItem("hp_last_contact", JSON.stringify({
                    show_phone: form.show_phone,
                    contact_phone_source: form.contact_phone_source,
                    contact_phone: form.contact_phone || "",
                }));
            } catch (_) { /* storage unavailable */ }
            if (!publishKeyRef.current) publishKeyRef.current = makeClientId("web");
            const meta = await persistDraft({ createEvenIfEmpty: true, throwOnError: true });
            if (!meta?.id) throw new Error(tr("تعذر حفظ المسودة"));
            const idKind = identifierKindFor(form.category);
            const idValue = identifierValue.trim();
            const { data } = await api.post(`/users/me/listing-drafts/${meta.id}/publish`, {
                idempotency_key: publishKeyRef.current,
                ...(form.defects_declaration
                    ? { defects_declaration: form.defects_declaration } : {}),
                // Publish-time only; explicit null clears a declared
                // identifier on edit (never autosaved in the draft).
                ...(idKind && idValue ? { [idKind]: idValue } : {}),
                ...(idKind && !idValue && identifierClear
                    ? { [idKind]: null } : {}),
            });
            draftDirtyRef.current = false;
            try { if (localDraftKey) localStorage.removeItem(localDraftKey); } catch (_) {}
            nav(`/listing/${data.listing_id}`);
        } catch (e) {
            if (e.response?.status === 409 && e.response?.data?.detail?.draft) {
                setDraftConflict(e.response.data.detail.draft);
                setDraftState("conflict");
            }
            setErr(formatApiError(e.response?.data?.detail) || e.message || tr("فشل النشر"));
        } finally { setBusy(false); }
    };

    // Local snapshot immediately + server autosave debounced 800ms.
    useEffect(() => {
        if (!user?.id || !hydratedRef.current || !localDraftKey) return;
        if (!isMeaningfulDraft(form) && !draftMetaRef.current?.id) return;
        const tid = setTimeout(() => {
            try {
                const { vin: _vin, imei: _imei, ...snapshotCf } =
                    form.custom_fields || {};
                localStorage.setItem(localDraftKey, JSON.stringify({
                    form: { ...form, custom_fields: snapshotCf },
                    step, meta: draftMetaRef.current,
                    publishKey: publishKeyRef.current, aiReview: aiReviewRef.current,
                }));
            } catch (_) { /* storage unavailable */ }
        }, 250);
        return () => clearTimeout(tid);
    }, [form, step, user?.id, localDraftKey]);
    useEffect(() => {
        if (!user?.id || !hydratedRef.current || busy) return;
        if (draftState === "conflict") return;
        if (!draftMetaRef.current?.id && !isMeaningfulDraft(form)) return;
        const tid = setTimeout(() => { persistDraft(); }, 800);
        return () => clearTimeout(tid);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [form, step]);

    // Draft list for the resume banner (stage 1, create flow only).
    useEffect(() => {
        if (!user || editId) return;
        api.get("/users/me/listing-drafts")
            .then(({ data }) => setDrafts((data.drafts || []).filter((d) => d.kind === "create")))
            .catch(() => setDrafts([]));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user, activeCountryCode]);

    const applyDraft = (draft, baseForm) => {
        const web = draft.ai_state?.web || {};
        setForm((f) => ({
            ...(baseForm || f),
            category: draft.category || "", subcategory: draft.subcategory || "",
            title: draft.title || "", description: draft.description || "",
            price: draft.price != null ? String(draft.price) : "",
            currency: draft.currency || f.currency,
            custom_fields: draft.custom_fields || {},
            images: draft.images || [], videos: draft.videos || [],
            city: draft.city || "", district: draft.district || "",
            location: web.location || {}, lat: draft.lat ?? null, lng: draft.lng ?? null,
            defects_declaration: draft.defects_declaration
                ?? f.defects_declaration ?? null,
            listing_mode: draft.listing_mode || f.listing_mode || "standard",
            barter: draft.barter ?? f.barter ?? null,
            rental_terms: draft.rental_terms ?? f.rental_terms ?? null,
            short_video: draft.short_video ?? f.short_video ?? null,
            min_offer_amount: draft.min_offer_amount ?? f.min_offer_amount ?? "",
            min_offer_visibility: draft.min_offer_visibility
                || f.min_offer_visibility || "public",
            show_phone: draft.show_phone !== false,
            contact_phone: web.contact_phone ?? draft.contact_phone ?? "",
            contact_phone_source: web.contact_phone_source
                || draft.contact_phone_source
                || (draft.contact_phone ? "custom" : "account"),
        }));
        const meta = { id: draft.id, version: draft.version };
        setDraftMeta(meta); draftMetaRef.current = meta;
        publishKeyRef.current = draft.ai_state?.publish_key || publishKeyRef.current;
        if (draft.ai_state?.ai_review) setAiReview(draft.ai_state.ai_review);
        setDraftConflict(null);
        setDraftState("saved");
        funnel("draft_resumed", draft.category);
        if (!web.location || !Object.keys(web.location).length) {
            const storedId = draft.location_id || draft.district_id || draft.city_id || draft.region_id;
            const cc = (draft.country_code || activeCountryCode || "SA").toUpperCase();
            const preselect = storedId
                ? fetchSelectionById(storedId, cc, lang)
                : resolveLegacySelection(cc, draft.city, draft.district, lang);
            preselect.then((selection) => {
                if (selection && Object.keys(selection).length) {
                    setForm((f) => ({ ...f, location: selection }));
                }
            }).catch(() => {});
        }
        setStep(2);
    };

    const discardDraft = async (draft) => {
        try {
            await api.delete(`/users/me/listing-drafts/${draft.id}`);
            setDrafts((ds) => ds.filter((d) => d.id !== draft.id));
            if (draftMetaRef.current?.id === draft.id) {
                setDraftMeta(null); draftMetaRef.current = null;
            }
            toast.success(tr("تم حذف المسودة"));
        } catch (_) { toast.error(tr("تعذر حذف المسودة")); }
    };

    // Discard the CURRENT draft (stage 2, with confirm): create flow
    // resets to a blank form; edit flow reverts to the live listing.
    const discardCurrentDraft = async () => {
        if (!await confirmDialog(tr("هل تريد حذف المسودة الحالية نهائيًا؟"))) return;
        const id = draftMetaRef.current?.id;
        try { if (id) await api.delete(`/users/me/listing-drafts/${id}`); } catch (_) {}
        try { if (localDraftKey) localStorage.removeItem(localDraftKey); } catch (_) {}
        setDraftMeta(null); draftMetaRef.current = null;
        setDraftConflict(null); setDraftState("");
        publishKeyRef.current = null; setAiReview(null);
        setFieldErrors({});
        if (editId && listingFormRef.current) {
            setForm(listingFormRef.current);
            setStep(2);
        } else {
            setForm((f) => ({
                ...f, category: "", subcategory: "", title: "", description: "",
                price: "", custom_fields: {}, images: [], videos: [],
            }));
            setStep(1);
        }
        toast.success(tr("تم حذف المسودة"));
    };

    const resolveConflict = async (keepMine) => {
        if (!draftConflict) return;
        if (!keepMine) { applyDraft(draftConflict); return; }
        setDraftState("");
        await persistDraft({ force: true });
        setDraftConflict(null);
    };

    // Transparent market range from similar active listings in the SAME
    // country (narrowed by subcategory/brand/model). Shown as a range
    // with sample size; the typed price is never overwritten — applying
    // the median is an explicit tap.
    const fetchPriceHint = async () => {
        if (!form.category) return;
        setPriceHintBusy(true);
        try {
            // Valuation (batch 2): suggest-price gives the narrow
            // range; POST /valuation adds expected days-to-sell from
            // real sold listings. Either failing never blocks posting.
            const [hintResult, valuationResult] = await Promise.allSettled([
                api.post("/listings/suggest-price", {
                    category: form.category,
                    subcategory: form.subcategory || undefined,
                    custom_fields: form.custom_fields || {},
                    country_code: activeCountryCode || undefined,
                    city: form.city || undefined,
                    title: form.title || undefined,
                }),
                api.post("/valuation", {
                    category: form.category,
                    subcategory: form.subcategory || undefined,
                    country_code: activeCountryCode || undefined,
                    city: form.city || undefined,
                }),
            ]);
            setPriceHint(hintResult.status === "fulfilled" ? hintResult.value.data : null);
            setValuationDays(valuationResult.status === "fulfilled"
                ? (valuationResult.value.data?.expected_days_to_sell || null) : null);
        } catch (_) { setPriceHint(null); setValuationDays(null); }
        finally { setPriceHintBusy(false); }
    };

    // Automatic debounced market hint (item 17): refetches when the
    // comparison keys change; never overwrites the typed price.
    const priceHintKey = JSON.stringify({
        c: form.category, s: form.subcategory,
        b: form.custom_fields?.brand, m: form.custom_fields?.model,
        y: form.custom_fields?.year, cond: form.custom_fields?.condition,
        city: form.city,
    });
    useEffect(() => {
        if (!form.category || isAuction
            || ["jobs", "services"].includes(form.category)) return;
        const tid = setTimeout(() => { fetchPriceHint(); }, 700);
        return () => clearTimeout(tid);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [priceHintKey]);

    // Sell-with-AI: upload image and auto-fill listing fields
    const [aiBusy, setAiBusy] = useState(false);
    const [editCountry, setEditCountry] = useState(null);
    const pinManualRef = useRef(false);
    const [geoBusy, setGeoBusy] = useState(false);
    const [geoMsg, setGeoMsg] = useState("");

    // Try to auto-fill the cascading location picker from the user's GPS.
    // Primary: hit our Geonames-backed /locations/locate (returns full path).
    // Fallback: legacy /geo/reverse (city/district strings only).
    const geoLocateAndFill = () => {
        if (!navigator.geolocation) { setGeoMsg(tr("❌ المتصفح لا يدعم تحديد الموقع")); return; }
        setGeoBusy(true); setGeoMsg("");
        navigator.geolocation.getCurrentPosition(
            async (pos) => {
                const lat = pos.coords.latitude;
                const lng = pos.coords.longitude;
                // 1) Try Geonames cascading reverse-geocode.
                try {
                    const { data } = await api.get("/locations/locate", {
                        params: { lat, lng, country: activeCountryCode || "SA", lang },
                    });
                    const sel = data?.selection || {};
                    const leaf = sel.city || sel.adm3 || sel.adm2 || sel.adm1;
                    if (leaf) {
                        pinManualRef.current = true;
                        setForm((f) => ({
                            ...f,
                            lat, lng,
                            location: sel,
                            ...selectionNames(sel),
                        }));
                        setGeoMsg(`${tr("تم اقتراح:")} ${leaf.name} ${tr("(يمكنك تغييرها)")}`);
                        setGeoBusy(false);
                        return;
                    }
                } catch (_) { /* fall through to legacy reverse */ }
                // 2) Legacy fallback.
                try {
                    const { data } = await api.get("/geo/reverse", { params: { lat, lng, lang: "ar" } });
                    if (data.out_of_area) {
                        setGeoMsg(tr("⚠️ موقعك خارج المنطقة المدعومة (الخليج + مصر). يرجى اختيار المدينة يدوياً."));
                    } else if (!data.city) {
                        setGeoMsg(tr("⚠️ تعذّر تحديد المدينة من موقعك. اختر يدوياً من القائمة."));
                    } else {
                        pinManualRef.current = true;
                        setForm((f) => ({
                            ...f,
                            lat, lng,
                            location: {},
                            city: data.city,
                            district: data.district || "",
                        }));
                        setGeoMsg(`${tr("تم اقتراح:")} ${data.city}${data.district ? " — " + data.district : ""} ${tr("(يمكنك تغييرها)")}`);
                    }
                } catch (_) {
                    setGeoMsg(tr("⚠️ تعذّر الاتصال بخدمة الموقع. حاول لاحقاً."));
                } finally { setGeoBusy(false); }
            },
            (err) => {
                setGeoBusy(false);
                const msg = err?.code === 1
                    ? tr("⚠️ رفضت الإذن للوصول للموقع. فعّل الموقع من إعدادات المتصفح ثم حاول مرة أخرى.")
                    : tr("⚠️ تعذّر الوصول للموقع. تأكد من تفعيل GPS.");
                setGeoMsg(msg);
            },
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
        );
    };

    const sellWithAI = async (file) => {
        if (!file) return;
        if (file.size > 8 * 1024 * 1024) { toast.error(tr("حجم الصورة كبير جداً (الحد الأقصى 8MB)")); return; }
        setAiBusy(true); setErr("");
        try {
            // Upload image to cloudinary first
            const imageUrl = await uploadImage(file);
            // Convert to base64 for AI
            const reader = new FileReader();
            const dataUrl = await new Promise((resolve, reject) => {
                reader.onload = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(file);
            });
            const { data } = await api.post("/ai/listing-autofill", {
                image_base64: dataUrl,
                category_key: form.category || undefined,
                subcategory_key: form.subcategory || undefined,
            });
            setForm((f) => ({
                ...f,
                images: imageUrl ? [imageUrl, ...f.images] : f.images,
            }));
            setAiReview(data);
            setStep(2);
            toast.success(tr("اقتراحات الذكاء الاصطناعي"));
        } catch (e) {
            setErr(formatApiError(e.response?.data?.detail) || tr("فشل تحليل الصورة بالذكاء الاصطناعي"));
        } finally { setAiBusy(false); }
    };


    // Extract still frames from a local video file (batch 5: AI video listing).
    // Frames are grabbed client-side and fed to the existing image autofill —
    // no server-side ffmpeg needed, and the video itself still uploads to
    // Cloudinary through the normal path and stays attached to the listing.
    const extractVideoFrames = (file, fractions = [0.25, 0.5, 0.75]) => new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const video = document.createElement("video");
        video.muted = true; video.playsInline = true; video.preload = "auto";
        const frames = [];
        const cleanup = () => URL.revokeObjectURL(url);
        video.onerror = () => { cleanup(); reject(new Error("video load failed")); };
        video.onloadedmetadata = async () => {
            try {
                const scale = Math.min(1, 1024 / (video.videoWidth || 1024));
                const canvas = document.createElement("canvas");
                canvas.width = Math.round((video.videoWidth || 1024) * scale);
                canvas.height = Math.round((video.videoHeight || 768) * scale);
                const ctx = canvas.getContext("2d");
                for (const frac of fractions) {
                    await new Promise((res) => {
                        const onSeeked = () => { video.removeEventListener("seeked", onSeeked); res(); };
                        video.addEventListener("seeked", onSeeked);
                        video.currentTime = Math.max(0.1, (video.duration || 1) * frac);
                    });
                    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                    frames.push(canvas.toDataURL("image/jpeg", 0.85));
                }
                cleanup(); resolve(frames);
            } catch (e) { cleanup(); reject(e); }
        };
        video.src = url;
    });

    const sellWithAIVideo = async (file) => {
        if (!file) return;
        if (file.size > 60 * 1024 * 1024) { toast.error(tr("حجم الفيديو كبير جداً (الحد الأقصى 60MB)")); return; }
        setAiBusy(true); setErr("");
        try {
            const frames = await extractVideoFrames(file);
            if (!frames.length) throw new Error("no frames");
            let data = null, usedFrame = null, lastErr = null;
            for (const frame of [frames[1], frames[0], frames[2]].filter(Boolean)) {
                try { ({ data } = await api.post("/ai/listing-autofill", { image_base64: frame })); usedFrame = frame; break; }
                catch (e) { lastErr = e; }
            }
            if (!data) throw lastErr || new Error("autofill failed");
            const videoUrl = await uploadVideo(file, () => {});
            let coverUrl = null;
            try {
                const blob = await (await fetch(usedFrame)).blob();
                coverUrl = await uploadImage(new File([blob], "video-cover.jpg", { type: "image/jpeg" }));
            } catch (_) { /* cover is best-effort */ }
            setForm((f) => ({
                ...f,
                videos: videoUrl ? [videoUrl, ...f.videos] : f.videos,
                images: coverUrl ? [coverUrl, ...f.images] : f.images,
            }));
            setAiReview(data);
            setStep(2);
            toast.success(tr("اقتراحات الذكاء الاصطناعي"));
        } catch (e) {
            setErr(formatApiError(e.response?.data?.detail) || tr("فشل تحليل الفيديو بالذكاء الاصطناعي"));
        } finally { setAiBusy(false); }
    };

    // Phase 3 (3F): AI diff review. Each chip applies only on tap; the
    // current typed value is shown next to the suggestion so a replace
    // is always an explicit choice.
    const aiFieldLabel = (key) => {
        const field = (cat?.fields || []).find((f) => f.key === key)
            || (safeCategories.find((c) => c.key === aiReview?.category_key)?.fields || [])
                .find((f) => f.key === key);
        return field ? pickLabel(field) : key;
    };
    const aiValueLabel = (key, value) => {
        const field = (cat?.fields || []).find((f) => f.key === key);
        const one = (v) => {
            const detail = (field?.options_detail || []).find((d) => String(d.key) === String(v));
            return detail ? (detail.label || detail.label_ar || String(v)) : String(v);
        };
        return Array.isArray(value) ? value.map(one).join(", ") : one(value);
    };
    const rejectAiSuggestion = (chipId) => {
        setAiReview((r) => {
            if (!r) return r;
            if (chipId === "category") return { ...r, category_key: "", subcategory_key: "" };
            if (chipId === "subcategory") return { ...r, subcategory_key: "" };
            if (chipId === "title") return { ...r, title: "" };
            if (chipId === "description") return { ...r, description: "" };
            if (chipId === "price") return { ...r, suggested_price_range: null, suggested_price_min: 0, suggested_price_max: 0 };
            if (chipId.startsWith("cf-")) {
                return { ...r, field_suggestions: (r.field_suggestions || []).filter((x) => x.key !== chipId.slice(3)) };
            }
            return r;
        });
    };
    const applyAiSuggestion = async (kind, payload) => {
        if (kind === "category") {
            // Preserve compatible typed fields; warn only on real loss.
            const ok = await chooseCategory(payload.category, payload.subcategory || "",
                { ...(form.custom_fields?.is_story ? { is_story: true } : {}),
                  ...(form.custom_fields?.is_auction ? { is_auction: true } : {}) });
            if (ok) setAiReview((r) => r ? { ...r, category_key: "", subcategory_key: "" } : r);
            return ok;
        }
        if (kind === "field") {
            const targetCat = aiReview?.category_key || form.category;
            const targetSub = aiReview?.subcategory_key || form.subcategory;
            if (!validateAiFieldSuggestion({ categories: safeCategories,
                categoryKey: targetCat, subcategoryKey: targetSub, suggestion: payload })) {
                rejectAiSuggestion(`cf-${payload.key}`);
                return false;
            }
            setForm((f) => ({ ...f, custom_fields: { ...f.custom_fields, [payload.key]: payload.value } }));
            rejectAiSuggestion(`cf-${payload.key}`);
            return true;
        }
        setForm((f) => ({ ...f, [kind]: payload }));
        rejectAiSuggestion(kind);
        return true;
    };
    const aiReviewPanel = () => {
        if (!aiReview) return null;
        const chips = [];
        const conf = (c) => c != null ? ` · ${Math.round(c * 100)}%` : "";
        const diff = (current, next) => `${current || "—"} ← ${next}`;
        if (aiReview.category_key && aiReview.category_key !== form.category
            && safeCategories.some((c) => c.key === aiReview.category_key
                && !["auctions", "all"].includes(c.key))) {
            const c = safeCategories.find((x) => x.key === aiReview.category_key);
            const sub = c?.subcategories?.find((x) => x.key === aiReview.subcategory_key);
            chips.push({ id: "category", testid: "ai-apply-category",
                label: `${tr("التصنيف")}: ${diff(pickName(cat), `${pickName(c)}${sub ? " › " + pickName(sub) : ""}`)}${conf(aiReview.confidence)}`,
                apply: () => applyAiSuggestion("category",
                    { category: aiReview.category_key, subcategory: aiReview.subcategory_key }) });
        } else if (aiReview.subcategory_key && aiReview.subcategory_key !== form.subcategory) {
            const sub = cat?.subcategories?.find((x) => x.key === aiReview.subcategory_key);
            if (sub) chips.push({ id: "subcategory", testid: "ai-apply-subcategory",
                label: `${tr("الفئة الفرعية")}: ${diff(pickName(cat?.subcategories?.find((x) => x.key === form.subcategory)), pickName(sub))}${conf(aiReview.confidence)}`,
                apply: () => { setForm((f) => ({ ...f, subcategory: aiReview.subcategory_key }));
                    rejectAiSuggestion("subcategory"); } });
        }
        if (aiReview.title && aiReview.title !== form.title) {
            chips.push({ id: "title", testid: "ai-apply-title",
                label: `${t("title")}: ${diff(form.title, aiReview.title)}`,
                apply: () => applyAiSuggestion("title", aiReview.title) });
        }
        if (aiReview.description && aiReview.description !== form.description) {
            chips.push({ id: "description", testid: "ai-apply-description",
                label: `${t("description")}: ${diff(form.description, aiReview.description)}`,
                apply: () => applyAiSuggestion("description", aiReview.description) });
        }
        const range = aiReview.suggested_price_range || {};
        const pMin = range.min ?? aiReview.suggested_price_min;
        const pMax = range.max ?? aiReview.suggested_price_max;
        const mid = range.mid || (pMin && pMax ? Math.round((pMin + pMax) / 2) : 0);
        if (mid && String(mid) !== String(form.price)) {
            const rangeText = pMin && pMax
                ? `${Number(pMin).toLocaleString()} – ${Number(pMax).toLocaleString()}`
                : Number(mid).toLocaleString();
            const sample = range.sample_size ?? aiReview.sample_size;
            chips.push({ id: "price", testid: "ai-apply-price",
                label: `${t("price")}: ${diff(form.price, rangeText)}${conf(range.confidence ?? aiReview.price_confidence)}${sample ? ` · ${sample} ${tr("إعلان")}` : ""}`,
                apply: () => applyAiSuggestion("price", String(mid)) });
        }
        for (const fsug of aiReview.field_suggestions || []) {
            if (String(form.custom_fields?.[fsug.key] ?? "") === String(fsug.value)) continue;
            const targetCat = aiReview.category_key || form.category;
            const targetSub = aiReview.subcategory_key || form.subcategory;
            if (!validateAiFieldSuggestion({ categories: safeCategories,
                categoryKey: targetCat, subcategoryKey: targetSub, suggestion: fsug })) continue;
            chips.push({ id: `cf-${fsug.key}`, testid: `ai-apply-field-${fsug.key}`,
                label: `${aiFieldLabel(fsug.key)}: ${diff(aiValueLabel(fsug.key, form.custom_fields?.[fsug.key] ?? ""), aiValueLabel(fsug.key, fsug.value))}${conf(fsug.confidence)}`,
                apply: () => applyAiSuggestion("field", fsug) });
        }
        if (!chips.length) return null;
        const acceptAll = () => {
            // Category first (preserving compatible fields), then the rest.
            const ordered = [...chips].sort((a, b) =>
                (a.id === "category" ? -1 : b.id === "category" ? 1 : 0));
            for (const chip of ordered) chip.apply();
        };
        return (
            <div data-testid="ai-review-panel" className="p-3 rounded-2xl bg-violet-50 dark:bg-violet-900/20 border border-violet-300 dark:border-violet-700 space-y-2">
                <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-violet-600" />
                    <span className="font-arabic font-black text-sm text-[var(--text)]">{tr("اقتراحات الذكاء الاصطناعي")}</span>
                    <button type="button" data-testid="ai-accept-all" onClick={acceptAll}
                        className="ms-auto px-2.5 py-1 rounded-full bg-violet-600 text-white text-[11px] font-arabic font-bold">{tr("قبول الكل")}</button>
                    <button type="button" data-testid="ai-review-dismiss" onClick={() => setAiReview(null)}
                        className="text-[11px] font-arabic font-bold text-[var(--text-muted)] hover:underline">{tr("إغلاق")}</button>
                </div>
                <p className="text-[11px] font-arabic-body text-[var(--text-muted)]">{tr("اضغط أي اقتراح لتطبيقه — لن يُستبدل ما كتبته دون اختيارك")}</p>
                <div className="flex flex-wrap gap-1.5">
                    {chips.map((chip) => (
                        <span key={chip.id} className="inline-flex items-center gap-1 ps-2.5 pe-1 py-1 rounded-full text-[11px] font-arabic font-bold border border-violet-300 bg-white/70 dark:bg-black/20 text-[var(--text)]">
                            <button type="button" data-testid={chip.testid} onClick={chip.apply} className="text-start hover:underline">
                                {chip.label}
                            </button>
                            <button type="button" data-testid={`${chip.testid}-reject`}
                                onClick={() => rejectAiSuggestion(chip.id)}
                                aria-label={tr("رفض الاقتراح")}
                                className="w-5 h-5 rounded-full text-[var(--danger)] hover:bg-red-50 flex items-center justify-center">
                                <X className="w-3 h-3" />
                            </button>
                        </span>
                    ))}
                </div>
            </div>
        );
    };

    // Taxonomy fields box (Phase 1): title/icon per category preserve the
    // old Details Box look; field definitions come from the backend.
    const TAXONOMY_BOX_TITLES = {
        cars: tr("تفاصيل السيارة"), phones: tr("تفاصيل الجوال"),
        furniture: tr("تفاصيل الأثاث"), electronics: tr("تفاصيل الجهاز"),
        jobs: tr("تفاصيل الوظيفة"), realestate: tr("تفاصيل العقار"),
        auctions: tr("تفاصيل المزاد"), services: tr("تفاصيل الخدمة"),
        livestock: tr("تفاصيل الحيوان"), equipment: tr("تفاصيل المعدات"),
    };
    const taxonomyBox = (extraProps = {}) => {
        if (!cat) return null;
        const titleKey = TAXONOMY_BOX_TITLES[form.category] || null;
        return (
            <TaxonomyFields
                category={cat}
                subcategory={form.subcategory}
                value={form.custom_fields}
                onChange={(patch) => setForm({ ...form, custom_fields: { ...form.custom_fields, ...patch } })}
                tr={tr}
                lang={lang}
                excludeKeys={[
                    // price_mode selector replaces the negotiable checkbox;
                    // min_increment renders once, in the auction extras.
                    "negotiable",
                    ...(["jobs", "services"].includes(form.category)
                        ? ["post_type"] : []),
                    // One title for jobs: the listing title IS the job
                    // title (synced to custom_fields.job_title below).
                    ...(form.category === "jobs"
                        ? ["job_title", "salary_currency"] : []),
                    ...(isAuction ? ["starting_bid", "end_date", "min_increment"] : []),
                ]}
                icon={<PremiumCategoryIcon categoryKey={form.category} subcategoryKey={form.subcategory} size={16} className="text-[var(--primary)]" />}
                title={titleKey || pickName(cat)}
                errors={Object.fromEntries(Object.entries(fieldErrors)
                    .filter(([k]) => k.startsWith("cf_"))
                    .map(([k, v]) => [k.slice(3), v]))}
                forceMoreOpen={Object.keys(fieldErrors).some((k) => k.startsWith("cf_"))}
                context={{
                    title: form.title, city: form.city,
                    sellerType: sellerTypeDefault(user),
                    startingBid: form.price,
                }}
                currency={country?.currency || form.currency || ""}
                onMoreToggle={() => funnel("posting_more_details_opened")}
                {...extraProps}
            />
        );
    };

    // Suggested title from identity fields (brand/model/year, type...).
    // Auto-fills only while the title is empty or still equals the
    // previous suggestion — a typed title is never overwritten.
    const subNode = cat?.subcategories?.find((x) => x.key === form.subcategory);
    const titleSuggestion = buildSuggestedTitle(form, cat, subNode, pickName, {
        rooms: tr("غرف"), areaUnit: tr("م²"),
    });
    const prevSuggestionRef = useRef("");
    useEffect(() => {
        if (!titleSuggestion) return;
        setForm((f) => {
            if (!f.title || f.title === prevSuggestionRef.current) {
                return { ...f, title: titleSuggestion };
            }
            return f;
        });
        prevSuggestionRef.current = titleSuggestion;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [titleSuggestion]);

    // Auction default duration actually set in state (item 4).
    useEffect(() => {
        if (!isAuction) return;
        if (!form.custom_fields?.auction_duration && !form.custom_fields?.end_date) {
            setForm((f) => (f.custom_fields?.auction_duration || f.custom_fields?.end_date
                ? f
                : { ...f, custom_fields: { ...f.custom_fields,
                    auction_duration: "7_days", end_time: undefined } }));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isAuction]);

    const priceMode = priceModeOf(form);
    const setPriceMode = (mode) => setForm((f) => ({
        ...f,
        custom_fields: { ...f.custom_fields, price_mode: mode, negotiable: undefined },
    }));

    // Auction extras kept from the old box: reserve / buy-now are system
    // keys (not taxonomy fields), plus the inline validation hints.
    const auctionExtras = () => {
        const cf = form.custom_fields || {};
        const startNum = parseFloat(form.price || 0);
        const incrementNum = parseFloat(cf.min_increment || cf.bid_increment || 0);
        const buyNowNum = parseFloat(cf.buy_now_price || 0);
        const incrementTooLow = incrementNum > 0 && startNum > 0 && incrementNum < startNum * 0.01;
        const buyNowBelowStart = buyNowNum > 0 && startNum > 0 && buyNowNum <= startNum;
        const numCell = (label, key, hint) => (
            <label className="block">
                <span className="block text-[10px] font-arabic font-bold text-[var(--text-muted)] mb-1">{label}</span>
                <div className="relative">
                    <input
                        type="number" inputMode="numeric" value={cf[key] || ""}
                        onChange={(e) => setForm({ ...form, custom_fields: { ...form.custom_fields, [key]: e.target.value } })}
                        data-testid={`field-${key}`}
                        className="w-full bg-[var(--surface-elevated)] rounded-xl px-2 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-latin pe-10"
                    />
                    <span className="absolute end-2 top-1/2 -translate-y-1/2 text-[10px] font-bold text-[var(--primary)] pointer-events-none">{country?.currency || form.currency || ""}</span>
                </div>
                {hint && <span className="block text-[9px] font-arabic-body text-[var(--text-muted)] mt-1">{hint}</span>}
            </label>
        );
        const suggestedIncrement = startNum > 0 ? Math.max(1, Math.round(startNum * 0.01)) : 0;
        return (
            <>
                <div className="col-span-2">
                    <span className="block text-[10px] font-arabic font-bold text-[var(--text-muted)] mb-1">{tr("مدة المزاد")}</span>
                    <div className="flex flex-wrap gap-1.5" data-testid="auction-duration-selector">
                        {[["3_days", tr("3 أيام")], ["5_days", tr("5 أيام")],
                          ["7_days", tr("7 أيام")], ["custom_date", tr("تاريخ مخصص")]].map(([mode, label]) => (
                            <button key={mode} type="button" data-testid={`auction-duration-${mode}`}
                                onClick={() => setForm((f) => ({ ...f, custom_fields: {
                                    ...f.custom_fields, auction_duration: mode,
                                    ...(mode === "custom_date" ? {} : { end_date: undefined }),
                                    end_time: undefined,
                                } }))}
                                className={`px-3 py-1.5 rounded-full text-xs font-arabic font-bold border transition-all ${(cf.auction_duration || "7_days") === mode ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}>
                                {label}
                            </button>
                        ))}
                    </div>
                    {cf.auction_duration === "custom_date" && (
                        <input aria-label={tr("تاريخ الانتهاء")} type="datetime-local" data-testid="field-end_date"
                            value={(cf.end_date || "").slice(0, 16)}
                            onChange={(e) => setForm((f) => ({ ...f, custom_fields: { ...f.custom_fields, end_date: e.target.value, end_time: undefined } }))}
                            className="mt-2 w-full bg-[var(--surface-elevated)] rounded-xl px-2 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)]" />
                    )}
                </div>
                {numCell(tr("أقل زيادة"), "min_increment",
                    suggestedIncrement ? `${tr("المقترح:")} ${suggestedIncrement.toLocaleString()}` : null)}
                {numCell(tr("السعر الاحتياطي (سري)"), "reserve_price", tr("لن يُباع تحته"))}
                {numCell(tr("اشتر الآن (Buy Now)"), "buy_now_price", buyNowNum > 0 ? tr("سيُبرز في الكرت") : null)}
                {fieldErrors.cf_end_date && (
                    <div className="col-span-2 text-[11px] text-[var(--danger)] font-arabic-body">{fieldErrors.cf_end_date}</div>
                )}
                {fieldErrors.cf_min_increment && (
                    <div className="col-span-2 text-[11px] text-[var(--danger)] font-arabic-body">{fieldErrors.cf_min_increment}</div>
                )}
                {(incrementTooLow || buyNowBelowStart) && (
                    <div className="col-span-2 text-[10px] font-arabic-body text-amber-700 dark:text-amber-400 space-y-0.5" data-testid="auc-validation">
                        {incrementTooLow && <div><TriangleAlert className="w-3.5 h-3.5 inline-block align-[-2px]" /> {tr("أقل زيادة منخفضة جداً (يفضّل 1% من سعر البداية أو أعلى)")}</div>}
                        {buyNowBelowStart && <div><TriangleAlert className="w-3.5 h-3.5 inline-block align-[-2px]" /> {tr("سعر «اشتر الآن» يجب أن يكون أعلى من سعر البداية")}</div>}
                    </div>
                )}
            </>
        );
    };

    // Generated factual description from filled primary fields; seller
    // notes already typed are kept (regeneration replaces only the
    // previously generated block).
    const generateDescription = () => {
        const cf = form.custom_fields || {};
        const lines = [];
        if (form.title) lines.push(form.title);
        const primary = cat ? visibleFields(cat, form.subcategory, cf)
            .filter((f) => f.prominence === "primary"
                && !["post_type", "negotiable", "salary_min", "salary_max",
                    "salary_period", "pricing_type", "rate"].includes(f.key)) : [];
        for (const f of primary) {
            const v = cf[f.key];
            if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)) continue;
            const detail = (f.options_detail || []).find((d) => String(d.key) === String(v));
            lines.push(`${pickLabel(f)}: ${detail ? (detail.label || detail.label_ar) : (Array.isArray(v) ? v.join(", ") : v)}`);
        }
        if (form.city) lines.push(`${tr("المدينة")}: ${form.city}${form.district ? ` — ${form.district}` : ""}`);
        const generated = generatedDescription(lines);
        if (!generated) return;
        setForm((f) => {
            const prev = prevGeneratedDescRef.current;
            let next = generated;
            if (f.description && prev && f.description.includes(prev)) {
                next = f.description.replace(prev, generated);
            } else if (f.description && f.description.trim().length >= 5) {
                next = `${generated}\n${f.description}`;
            }
            prevGeneratedDescRef.current = generated;
            return { ...f, description: next.slice(0, 4000) };
        });
    };

    // Single media strip used in stage 1 and stage 2 (item 15):
    // add-more inside the strip, reorder, explicit cover, retry failed.
    const mediaStrip = (include3d = true) => (
        <div data-testid="media-strip" className="space-y-2">
            <div className="flex flex-wrap gap-2">
                <label className="cursor-pointer flex items-center gap-1.5 px-3 py-2 rounded-full border border-dashed border-[var(--border)] hover:border-[var(--primary)] text-xs font-arabic font-bold text-[var(--text)]">
                    <ImageIcon className="w-4 h-4 text-[var(--primary)]" /> {t("gallery")}
                    <input data-testid="upload-images" type="file" accept="image/*" multiple className="hidden" onChange={(e) => onFiles(e.target.files, "image")} disabled={busy} />
                </label>
                <label className="cursor-pointer flex items-center gap-1.5 px-3 py-2 rounded-full border border-dashed border-[var(--border)] hover:border-[var(--primary)] text-xs font-arabic font-bold text-[var(--text)]">
                    <CameraIcon className="w-4 h-4 text-[var(--primary)]" /> {t("camera")}
                    <input data-testid="capture-camera" type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => onFiles(e.target.files, "image")} disabled={busy} />
                </label>
                <label className="cursor-pointer flex items-center gap-1.5 px-3 py-2 rounded-full border border-dashed border-[var(--border)] hover:border-[var(--primary)] text-xs font-arabic font-bold text-[var(--text)]">
                    <Video className="w-4 h-4 text-[var(--accent)]" /> {tr("فيديو")}
                    <input data-testid="upload-videos" type="file" accept="video/*" className="hidden" onChange={(e) => onFiles(e.target.files, "video")} disabled={busy} />
                </label>
                {include3d && (<label className="cursor-pointer flex items-center gap-1.5 px-3 py-2 rounded-full border border-dashed border-cyan-500/40 hover:border-cyan-500 text-xs font-arabic font-bold text-[var(--text)]">
                    <Box className="w-4 h-4 text-[var(--primary)]" /> {form.custom_fields?.model_3d_url ? tr("استبدال نموذج 3D") : tr("نموذج 3D")}
                    <input data-testid="upload-model-3d" type="file" accept=".glb,.gltf,model/gltf-binary,model/gltf+json" className="hidden" onChange={(e) => onFiles(e.target.files, "model")} disabled={busy} />
                </label>)}
                {form.custom_fields?.model_3d_url && (
                    <button type="button" data-testid="remove-model-3d"
                        onClick={() => setForm((f) => ({ ...f, custom_fields: { ...f.custom_fields, model_3d_url: "" } }))}
                        className="px-3 py-2 rounded-full border border-red-300 text-red-600 font-arabic font-bold text-xs hover:bg-red-50">
                        {tr("إزالة نموذج 3D")}
                    </button>
                )}
            </div>
            {uploads.length > 0 && (
                <div data-testid="upload-progress-list" className="space-y-1.5">
                    {uploads.map((u) => (
                        <div key={u.id} className={`bg-[var(--surface-elevated)] rounded-xl px-3 py-2 border ${u.status === "error" ? "border-red-300" : u.status === "done" ? "border-emerald-300" : "border-[var(--border)]"}`}>
                            <div className="flex items-center gap-2 mb-1">
                                {u.type === "image" ? <ImageIcon className="w-3.5 h-3.5 text-[var(--text-muted)]" /> : <Video className="w-3.5 h-3.5 text-[var(--text-muted)]" />}
                                <span className="font-arabic-body text-xs text-[var(--text)] truncate flex-1">{u.name}</span>
                                <span className="font-latin font-bold text-[10px] tabular-nums" data-testid={`progress-${u.id}`}>
                                    {u.status === "error" ? tr("فشل") : u.status === "done" ? <Check className="w-3.5 h-3.5 inline-block" /> : `${u.progress}%`}
                                </span>
                                {u.status === "error" && u.file && (
                                    <button type="button" data-testid={`upload-retry-${u.id}`} onClick={() => retryUpload(u)}
                                        className="text-[11px] font-arabic font-bold text-[var(--primary)] hover:underline">
                                        {tr("إعادة المحاولة")}
                                    </button>
                                )}
                            </div>
                            <div className="h-1.5 bg-[var(--border)]/40 rounded-full overflow-hidden">
                                <div className={`h-full rounded-full transition-all duration-200 ${u.status === "error" ? "bg-[var(--danger)]" : u.status === "done" ? "bg-[var(--success)]" : "bg-[var(--primary)]"}`}
                                    style={{ width: `${u.status === "error" ? 100 : u.progress}%` }} />
                            </div>
                            {u.error && <div className="text-[10px] text-[var(--danger)] mt-1 font-arabic-body">{u.error}</div>}
                        </div>
                    ))}
                </div>
            )}
            {form.images.length > 0 && (
                <>
                    <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                        {form.images.map((src, i) => (
                            <div key={`${src}-${i}`} className="relative aspect-square rounded-xl overflow-hidden border border-[var(--border)]">
                                <img src={src} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                                {i === 0 && <span className="absolute bottom-1 start-1 bg-[var(--primary)] text-[var(--primary-fg)] text-[9px] font-arabic font-bold px-1.5 py-0.5 rounded-full">{tr("الغلاف")}</span>}
                                <button type="button" data-testid={`remove-img-${i}`} onClick={() => setForm({ ...form, images: form.images.filter((_, idx) => idx !== i) })} aria-label={tr("حذف")} className="absolute top-1 right-1 w-8 h-8 bg-[var(--danger)] text-white rounded-full flex items-center justify-center"><X className="w-3 h-3" /></button>
                                <div className="absolute bottom-1 end-1 flex gap-1">
                                    <button type="button" data-testid={`img-cover-${i}`} onClick={() => makeCover(i)} aria-label={tr("اجعلها الغلاف")} className="w-8 h-8 bg-black/55 text-white rounded-full text-[11px] flex items-center justify-center"><Star className="w-3.5 h-3.5" /></button>
                                    <button type="button" data-testid={`img-move-prev-${i}`} onClick={() => moveImage(i, -1)} aria-label={tr("نقل للأمام")} className="w-8 h-8 bg-black/55 text-white rounded-full text-[11px]">‹</button>
                                    <button type="button" data-testid={`img-move-next-${i}`} onClick={() => moveImage(i, 1)} aria-label={tr("نقل للخلف")} className="w-8 h-8 bg-black/55 text-white rounded-full text-[11px]">›</button>
                                </div>
                            </div>
                        ))}
                    </div>
                    {form.images.length > 1 && <p className="text-[11px] text-[var(--text-muted)] font-arabic-body">{tr("الصورة الأولى هي الغلاف — استخدم الأسهم للترتيب أو النجمة لاختيار الغلاف")}</p>}
                </>
            )}
            {form.videos.length > 0 && (
                <div className="grid grid-cols-2 gap-2">
                    {form.videos.map((src, i) => (
                        <div key={`${src}-${i}`} className="relative aspect-video rounded-xl overflow-hidden border border-[var(--border)] bg-black">
                            <video src={src} controls className="w-full h-full object-cover" />
                            <button type="button" data-testid={`remove-vid-${i}`} onClick={() => setForm({ ...form, videos: form.videos.filter((_, idx) => idx !== i) })} className="absolute top-1 right-1 w-6 h-6 bg-[var(--danger)] text-white rounded-full flex items-center justify-center"><X className="w-3 h-3" /></button>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );

    const draftStatusText = {
        saving: tr("جارٍ حفظ المسودة..."),
        saved: tr("حُفظت المسودة تلقائيًا"),
        error: tr("تعذر حفظ المسودة — ستُحاول مجددًا"),
        conflict: tr("تغيّرت المسودة من جهاز آخر"),
    }[draftState] || "";

    return (
        <div className="max-w-4xl mx-auto px-3 sm:px-6 py-6 pb-24">
            <div className="mb-6">
                <h1 className="font-arabic font-black text-2xl sm:text-3xl text-[var(--text)] mb-2">{t("post_title")}</h1>
                <div className="flex items-center gap-2">
                    {[1, 2].map((n) => (
                        <div key={n} className="flex-1 flex items-center gap-2">
                            <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-xs font-arabic transition-all ${step >= n ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "bg-[var(--surface-elevated)] text-[var(--text-muted)]"}`}>
                                {step > n ? <Check className="w-4 h-4" /> : n}
                            </div>
                            <span className="text-xs font-arabic font-bold text-[var(--text)]">
                                {n === 1 ? tr("ابدأ") : tr("أكمل وانشر")}
                            </span>
                            {n < 2 && <div className={`flex-1 h-0.5 transition-all ${step > n ? "bg-[var(--primary)]" : "bg-[var(--border)]"}`}></div>}
                        </div>
                    ))}
                </div>
                <div className="text-xs text-[var(--text-muted)] mt-2 font-arabic-body flex items-center justify-between gap-2">
                    <span>{step === 1
                        ? tr("صورة أو كلمة واحدة تكفي للبدء")
                        : tr("الأساسيات أولًا — والتفاصيل الإضافية مطوية")}</span>
                    {draftStatusText && <span data-testid="draft-status">{draftStatusText}</span>}
                </div>
            </div>

            {err && <div className="bg-red-50 dark:bg-red-900/20 text-red-600 text-sm rounded-xl p-3 mb-4 font-arabic-body">{err}</div>}
            {draftConflict && (
                <div data-testid="draft-conflict" className="bg-amber-50 dark:bg-amber-900/20 border border-amber-300 rounded-xl p-3 mb-4 font-arabic-body text-sm text-[var(--text)]">
                    <div className="font-arabic font-bold mb-1">{tr("تغيّرت هذه المسودة من جهاز آخر")}</div>
                    <div className="text-xs text-[var(--text-muted)] mb-2">
                        {tr("نسخة الخادم:")} {draftConflict.title || tr("بدون عنوان")}
                        {draftConflict.updated_at ? ` — ${new Date(draftConflict.updated_at).toLocaleString()}` : ""}
                    </div>
                    <div className="flex gap-2">
                        <button type="button" data-testid="conflict-keep-mine" onClick={() => resolveConflict(true)} className="px-3 py-1.5 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] text-xs font-arabic font-bold">{tr("احتفظ بنسختي")}</button>
                        <button type="button" data-testid="conflict-use-server" onClick={() => resolveConflict(false)} className="px-3 py-1.5 rounded-full bg-[var(--surface-elevated)] text-[var(--text)] text-xs font-arabic font-bold border border-[var(--border)]">{tr("استخدم نسخة الجهاز الآخر")}</button>
                    </div>
                </div>
            )}

            {/* Step 1: Category */}
            {step === 1 && (
                <div className="bg-[var(--surface)] rounded-3xl p-5 border border-[var(--border)]">
                    {drafts.length > 0 && (
                        <div data-testid="draft-resume-list" className="mb-5 space-y-2">
                            <div className="font-arabic font-black text-sm text-[var(--text)] flex items-center gap-1.5">
                                <History className="w-4 h-4 text-[var(--primary)]" /> {tr("مسوداتك المحفوظة")}
                            </div>
                            {drafts.map((d) => (
                                <div key={d.id} className="flex items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-3">
                                    {(d.images || [])[0]
                                        ? <img src={d.images[0]} alt={d.title || ""} loading="lazy" decoding="async" width={44} height={44} className="w-11 h-11 rounded-xl object-cover shrink-0" />
                                        : <div className="w-11 h-11 rounded-xl bg-[var(--surface)] flex items-center justify-center shrink-0"><ImageIcon className="w-5 h-5 text-[var(--text-muted)]" /></div>}
                                    <button type="button" data-testid={`draft-resume-${d.id}`} onClick={() => applyDraft(d)} className="flex-1 min-w-0 text-start">
                                        <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{d.title || tr("مسودة بدون عنوان")}</div>
                                        <div className="text-[11px] text-[var(--text-muted)] font-arabic-body">
                                            {pickName(safeCategories.find((c) => c.key === d.category)) || d.category || ""}
                                            {d.city ? ` • ${d.city}` : ""}
                                            {d.updated_at ? ` • ${new Date(d.updated_at).toLocaleDateString()}` : ""}
                                        </div>
                                    </button>
                                    <span className="text-[11px] font-arabic font-bold text-[var(--primary)]">{tr("استئناف")}</span>
                                    <button type="button" data-testid={`draft-discard-${d.id}`} onClick={async () => { if (await confirmDialog(tr("هل تريد حذف المسودة الحالية نهائيًا؟"))) discardDraft(d); }} className="p-1.5 text-[var(--danger)]" aria-label={tr("حذف المسودة")}>
                                        <Trash2 className="w-4 h-4" />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}

                    {/* Category search by word / dialect synonym */}
                    <div className="relative mb-3">
                        <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-muted)]" />
                        <input aria-label={tr("ما الذي تريد نشره؟ اكتب كلمة واحدة…")}
                            data-testid="category-search"
                            value={catQuery}
                            onChange={(e) => setCatQuery(e.target.value)}
                            placeholder={tr("ما الذي تريد نشره؟ اكتب كلمة واحدة…")}
                            className="w-full bg-[var(--surface-elevated)] rounded-2xl ps-10 pe-3 py-3 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body"
                        />
                    </div>
                    {catQuery.trim().length >= 2 && (
                        <div data-testid="category-search-results" className="flex flex-wrap gap-2 mb-5">
                            {catSearchResults.length === 0 && (
                                <span className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("لا نتائج — جرّب كلمة أخرى أو تصفح الفئات")}</span>
                            )}
                            {catSearchResults.map(({ cat: c, sub }) => (
                                <button
                                    key={`${c.key}-${sub?.key || ""}`}
                                    type="button"
                                    data-testid={`cat-result-${c.key}${sub ? `-${sub.key}` : ""}`}
                                    onClick={() => chooseCategory(c.key, sub?.key || "", {},
                                        { stayStage1: !sub || ["jobs", "services"].includes(c.key) })}
                                    className="px-3 py-2 rounded-full border border-[var(--primary)]/40 bg-[var(--primary)]/5 text-sm font-arabic font-bold text-[var(--text)] hover:bg-[var(--primary)]/15 inline-flex items-center gap-1.5"
                                >
                                    <PremiumCategoryIcon categoryKey={c.key} subcategoryKey={sub?.key} size={15} className="text-[var(--primary)] shrink-0" />
                                    {sub ? `${pickName(c)} › ${pickName(sub)}` : pickName(c)}
                                </button>
                            ))}
                        </div>
                    )}
                    {lastCategory?.category && safeCategories.some((c) => c.key === lastCategory.category) && (
                        <button
                            type="button"
                            data-testid="last-category"
                            onClick={() => chooseCategory(lastCategory.category, lastCategory.subcategory || "", {},
                                { stayStage1: ["jobs", "services"].includes(lastCategory.category) })}
                            className="mb-5 flex items-center gap-2 text-xs font-arabic font-bold text-[var(--primary)] hover:underline"
                        >
                            <History className="w-3.5 h-3.5" />
                            {tr("آخر فئة استخدمتها:")} {pickName(safeCategories.find((c) => c.key === lastCategory.category))}
                        </button>
                    )}
                    <h2 className="font-arabic font-black text-lg text-[var(--text)] mb-3 flex items-center gap-2"><Sparkles className="w-4 h-4 text-[var(--accent)]" /> {tr("ماذا تريد أن تنشر؟")}</h2>
                    <div data-testid="category-grid" className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-5">
                            {safeCategories.filter((c) => !["all", "auctions"].includes(c.key)).map((c) => (
                                <button
                                    key={c.key}
                                    type="button"
                                    data-testid={`cat-grid-${c.key}`}
                                    onClick={() => chooseCategory(c.key, "", {}, { stayStage1: true })}
                                    className={`rounded-2xl border px-3 py-3 text-start font-arabic font-bold text-sm text-[var(--text)] hover:border-[var(--primary)] flex items-center gap-2 ${form.category === c.key ? "border-[var(--primary)] bg-[var(--primary)]/10" : "border-[var(--border)] bg-[var(--surface-elevated)]"}`}
                                >
                                    <PremiumCategoryIcon categoryKey={c.key} size={20} className="text-[var(--primary)] shrink-0" />
                                    {pickName(c)}
                                </button>
                            ))}
                        </div>
                    {/* One compact start row: upload + AI photo + AI video
                        (merged; was media strip + two hero AI cards). */}
                    <div className="mb-5" data-testid="start-media-row">
                        <div className="font-arabic font-black text-sm text-[var(--text)] mb-2">{tr("ابدأ بصورة أو فيديو")}</div>
                        {mediaStrip(false)}
                        <div className="flex flex-wrap gap-2 mt-2">
                            <label data-testid="sell-with-ai-btn" className={`cursor-pointer flex items-center gap-1.5 px-3 py-2 rounded-full border border-[var(--primary)] bg-[var(--primary)]/10 text-xs font-arabic font-bold text-[var(--text)] ${aiBusy ? "pointer-events-none opacity-70" : ""}`}>
                                <input type="file" accept="image/*" className="hidden" onChange={(e) => sellWithAI(e.target.files?.[0])} />
                                <Sparkle className="w-4 h-4 text-[var(--primary)]" /> {aiBusy ? tr("جارٍ تحليل الصورة...") : tr("تعبئة ذكية من صورة")}
                            </label>
                            <label data-testid="sell-with-ai-video-btn" className={`cursor-pointer flex items-center gap-1.5 px-3 py-2 rounded-full border border-[var(--accent)] bg-[var(--accent)]/10 text-xs font-arabic font-bold text-[var(--text)] ${aiBusy ? "pointer-events-none opacity-70" : ""}`}>
                                <input type="file" accept="video/*" className="hidden" onChange={(e) => sellWithAIVideo(e.target.files?.[0])} />
                                <Video className="w-4 h-4 text-[var(--accent)]" /> {aiBusy ? tr("جارٍ تحليل الفيديو...") : tr("تعبئة ذكية من فيديو")}
                            </label>
                        </div>
                    </div>

                    {/* Format/intent shortcuts as one chip row under the
                        grid (they are modifiers, not peer categories). */}
                    <div className="flex flex-wrap gap-2" data-testid="format-chips">
                        <button type="button" data-testid="entry-story" aria-pressed={!!form.custom_fields?.is_story}
                            onClick={() => setForm((f) => ({ ...f, subcategory: "", custom_fields: { ...f.custom_fields, is_story: f.custom_fields?.is_story ? undefined : true, is_auction: undefined } }))}
                            className={`px-3 py-2 rounded-full text-xs font-arabic font-bold border inline-flex items-center gap-1.5 ${form.custom_fields?.is_story ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}>
                            <Film className="w-4 h-4" /> {tr("نشر ستوري")}
                        </button>
                        <button type="button" data-testid="entry-auction" aria-pressed={!!form.custom_fields?.is_auction}
                            onClick={() => setForm((f) => ({ ...f, subcategory: "", custom_fields: { ...f.custom_fields, is_auction: f.custom_fields?.is_auction ? undefined : true, is_story: undefined } }))}
                            className={`px-3 py-2 rounded-full text-xs font-arabic font-bold border inline-flex items-center gap-1.5 ${form.custom_fields?.is_auction ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}>
                            <Gavel className="w-4 h-4" /> {tr("إنشاء مزاد")}
                        </button>
                    </div>
                    {(form.custom_fields?.is_story || form.custom_fields?.is_auction) && (
                        <p className="text-[11px] text-[var(--text-muted)] font-arabic-body mt-2">
                            {form.custom_fields?.is_story
                                ? tr("صيغة ستوري: اختر الفئة الحقيقية ثم ارفع فيديو قصيرًا في الخطوة التالية")
                                : tr("صيغة مزاد: اختر الفئة الحقيقية ثم حدد سعر البداية والمدة")}
                        </p>
                    )}

                    {/* Intent (jobs/services) + subcategory asked in stage 1 */}
                    {form.category && (
                        <div className="mt-5 space-y-3" data-testid="stage1-selection">
                            <div className="font-arabic font-black text-sm text-[var(--text)]">
                                {pickName(cat)}
                                {subNode ? ` › ${pickName(subNode)}` : ""}
                            </div>
                            {fieldErrors.category && <p className="text-[11px] text-[var(--danger)] font-arabic-body">{fieldErrors.category}</p>}
                            {["jobs", "services"].includes(form.category) && (
                                <div data-testid="intent-panel" tabIndex={-1}
                                    className={`rounded-2xl border-2 p-3 ${fieldErrors.intent ? "border-red-400" : "border-[var(--border)]"}`}>
                                    <div className="text-sm font-arabic font-black text-[var(--text)] mb-2">{tr("نية النشر")} *</div>
                                    <div className="grid grid-cols-2 gap-2">
                                        {(form.category === "jobs"
                                            ? [["offer", tr("عرض وظيفة")], ["seeker", tr("باحث عن عمل")]]
                                            : [["offer", tr("تقديم خدمة")], ["request", tr("طلب خدمة")]]
                                        ).map(([key, label]) => (
                                            <button key={key} type="button" data-testid={`intent-${key}`}
                                                onClick={() => setForm((f) => ({
                                                    ...f,
                                                    subcategory: f.subcategory,
                                                    custom_fields: { ...f.custom_fields, post_type: key },
                                                }))}
                                                className={`rounded-xl py-3 px-3 font-arabic font-black text-sm border-2 transition-all ${form.custom_fields?.post_type === key ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}>
                                                {label}
                                            </button>
                                        ))}
                                    </div>
                                    {fieldErrors.intent && <p className="text-[11px] text-[var(--danger)] font-arabic-body mt-1">{fieldErrors.intent}</p>}
                                </div>
                            )}
                            {cat?.subcategories?.length > 0 && (
                                <div data-testid="subcategory-panel" tabIndex={-1}
                                    className={`rounded-2xl border-2 p-3 ${fieldErrors.subcategory ? "border-red-400" : "border-[var(--border)]"}`}>
                                    <div className="text-sm font-arabic font-black text-[var(--text)] mb-2">{tr("الفئة الفرعية")} *</div>
                                    {cat.subcategories.length > 8 && (
                                        <input data-testid="subcategory-search" value={subQuery}
                                            onChange={(e) => setSubQuery(e.target.value)}
                                            placeholder={tr("ابحث في التصنيفات الفرعية...")}
                                            aria-label={tr("ابحث في التصنيفات الفرعية...")}
                                            className="w-full mb-2 bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                                    )}
                                    <div className="flex flex-wrap gap-1.5">
                                        {cat.subcategories.filter((sub) => !subQuery.trim()
                                            || pickName(sub).includes(subQuery.trim())
                                            || sub.key.includes(subQuery.trim().toLowerCase())).map((sub) => (
                                            <button key={sub.key} type="button" data-testid={`sub-chip-${sub.key}`}
                                                onClick={() => {
                                                    const mirror = { services: "service_type", livestock: "animal_type", realestate: "property_type" }[form.category];
                                                    setForm((f) => ({
                                                        ...f, subcategory: sub.key,
                                                        custom_fields: mirror
                                                            ? { ...f.custom_fields, [mirror]: sub.key }
                                                            : f.custom_fields,
                                                    }));
                                                }}
                                                className={`px-3 py-1.5 rounded-full text-xs font-arabic font-bold border transition-all inline-flex items-center gap-1.5 ${form.subcategory === sub.key ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}>
                                                <PremiumCategoryIcon categoryKey={form.category} subcategoryKey={sub.key} size={14} className="shrink-0" />
                                                {pickName(sub)}
                                            </button>
                                        ))}
                                    </div>
                                    {fieldErrors.subcategory && <p className="text-[11px] text-[var(--danger)] font-arabic-body mt-1">{fieldErrors.subcategory}</p>}
                                </div>
                            )}
                        </div>
                    )}
                </div>
            )}

            {/* Step 2: Details */}
            {step === 2 && (
                <div className="bg-[var(--surface)] rounded-3xl p-5 border border-[var(--border)] space-y-4">
                    {/* Mode banners */}
                    {form.custom_fields?.is_story && (
                        <div className="flex items-center gap-3 p-3 rounded-2xl bg-pink-50 dark:bg-pink-900/20 border border-pink-300 dark:border-pink-700">
                            <Film className="w-5 h-5 text-pink-600 shrink-0" />
                            <div className="flex-1">
                                <div className="font-arabic font-black text-sm text-[var(--text)]">{tr("وضع الستوري — فيديو قصير مطلوب")}</div>
                                <div className="font-arabic-body text-[11px] text-[var(--text-muted)]">{tr("ارفع فيديو + عنوان + سعر + مدينة. لا حاجة لتفاصيل كثيرة.")}</div>
                            </div>
                        </div>
                    )}
                    {form.custom_fields?.is_auction && (
                        <div className="flex items-center gap-3 p-3 rounded-2xl bg-amber-50 dark:bg-amber-900/20 border border-amber-300 dark:border-amber-700">
                            <Gavel className="w-5 h-5 text-amber-600 shrink-0" />
                            <div className="flex-1">
                                <div className="font-arabic font-black text-sm text-[var(--text)]">{tr("وضع المزاد")}</div>
                                <div className="font-arabic-body text-[11px] text-[var(--text-muted)]">{tr("السعر الذي تضعه هنا = السعر الابتدائي للمزايدة.")}</div>
                            </div>
                        </div>
                    )}
                    {form.custom_fields?.is_deal && (
                        <div className="flex items-center gap-3 p-3 rounded-2xl bg-red-50 dark:bg-red-900/20 border border-red-300 dark:border-red-700">
                            <Tag className="w-5 h-5 text-red-600 shrink-0" />
                            <div className="flex-1">
                                <div className="font-arabic font-black text-sm text-[var(--text)]">{tr("وضع صفقة اليوم")}</div>
                                <div className="font-arabic-body text-[11px] text-[var(--text-muted)]">{tr("يظهر إعلانك في قسم الصفقات المميزة بسعر منافس.")}</div>
                            </div>
                        </div>
                    )}

                    {aiReviewPanel()}
                    <div className="flex items-center justify-between gap-2">
                        <h2 className="font-arabic font-bold text-lg text-[var(--text)]">{t("listing_details")}</h2>
                        <button type="button" data-testid="discard-current-draft" onClick={discardCurrentDraft}
                            className="text-[11px] font-arabic font-bold text-[var(--danger)] hover:underline flex items-center gap-1">
                            <Trash2 className="w-3.5 h-3.5" /> {tr("حذف المسودة")}
                        </button>
                    </div>

                    {/* Category summary — asked once in stage 1 (item 3) */}
                    <div data-testid="category-summary" className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-3">
                        <div className="min-w-0">
                            <div className="text-[11px] font-arabic font-bold text-[var(--text-muted)]">{tr("التصنيف")}</div>
                            <div className="font-arabic font-black text-sm text-[var(--text)] truncate">
                                {pickName(cat) || tr("اختر الفئة")}
                                {subNode ? ` › ${pickName(subNode)}` : ""}
                            </div>
                            {form.custom_fields?.post_type && (
                                <div className="text-[11px] font-arabic-body text-[var(--text-muted)]">
                                    {form.custom_fields.post_type === "seeker" ? tr("باحث عن عمل")
                                        : form.custom_fields.post_type === "request" ? tr("طلب خدمة")
                                        : form.category === "jobs" ? tr("عرض وظيفة") : tr("تقديم خدمة")}
                                </div>
                            )}
                        </div>
                        <button type="button" data-testid="change-category" onClick={() => setStep(1)}
                            className="shrink-0 px-3 py-1.5 rounded-full border border-[var(--primary)] text-[var(--primary)] text-xs font-arabic font-bold">
                            {tr("تغيير")}
                        </button>
                    </div>
                    {(fieldErrors.category || fieldErrors.intent || fieldErrors.subcategory) && (
                        <p className="text-[11px] text-[var(--danger)] font-arabic-body">
                            {fieldErrors.category || fieldErrors.intent || fieldErrors.subcategory}
                        </p>
                    )}
                    {!form.category && catSuggestion && (
                        <button type="button" data-testid="category-suggestion"
                            onClick={() => { chooseCategory(catSuggestion.category, catSuggestion.subcategory || "",
                                { ...(form.custom_fields?.is_story ? { is_story: true } : {}),
                                  ...(form.custom_fields?.is_auction ? { is_auction: true } : {}) },
                                { stayStage1: ["jobs", "services"].includes(catSuggestion.category) });
                                setCatSuggestion(null); }}
                            className="px-2.5 py-1.5 rounded-full text-[11px] font-arabic font-bold border border-violet-300 bg-violet-50 dark:bg-violet-900/20 text-[var(--text)] flex items-center gap-1">
                            <Sparkles className="w-3 h-3 text-violet-600" />
                            {tr("التصنيف")}: {pickName(safeCategories.find((c) => c.key === catSuggestion.category))}
                            {catSuggestion.confidence != null ? ` · ${Math.round(catSuggestion.confidence * 100)}%` : ""}
                        </button>
                    )}

                    {/* Primary taxonomy fields first (basics order, item 3).
                        Jobs/services salary/rate composites live inside. */}
                    {form.category && !form.custom_fields?.is_story && (
                        isAuction
                            ? taxonomyBox({ children: auctionExtras() })
                            : taxonomyBox()
                    )}
                    {isAuction && !cat && (
                        <div className="grid grid-cols-2 gap-3" data-testid="auction-extras">{auctionExtras()}</div>
                    )}
                    {isAuction && (
                        <p className="text-[10px] font-arabic-body text-[var(--text-muted)]">{tr("مدة المزاد من يوم إلى 7 أيام كحد أقصى؛ وينتهي تلقائيًا ويُنقل إلى ملفك الشخصي.")}</p>
                    )}
                    {qualityWarnings.length > 0 && (
                        <p data-testid="quality-warnings" className="text-[11px] text-amber-700 dark:text-amber-400 font-arabic-body">
                            {tr("تنبيه جودة — حقول ناقصة من الإعلان الأصلي:")} {qualityWarnings.join("، ")}
                        </p>
                    )}

                    {/* Title after specs; suggestion updates live */}
                    <div>
                        <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1.5">{form.category === "jobs" ? tr("المسمى الوظيفي") : t("title")} *</label>
                        <input aria-label={form.category === "jobs" ? tr("مثال: مندوب مبيعات") : tr("مثال: تويوتا كامري 2020 — وارد الخليج")} data-testid="post-title" value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value, custom_fields: f.category === "jobs" ? { ...f.custom_fields, job_title: e.target.value } : f.custom_fields }))} onBlur={() => setFieldErrors((e) => ({ ...e, title: form.title.trim().length >= 4 ? undefined : tr("أدخل عنوانًا من 4 أحرف على الأقل") }))} maxLength={120} className={`w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border ${fieldErrors.title ? "border-red-400" : "border-[var(--border)]"} text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body`} placeholder={form.category === "jobs" ? tr("مثال: مندوب مبيعات") : tr("مثال: تويوتا كامري 2020 — وارد الخليج")} />
                        {fieldErrors.title && <p className="text-[11px] text-[var(--danger)] font-arabic-body mt-1">{fieldErrors.title}</p>}
                        {form.category !== "jobs" && titleSuggestion && form.title !== titleSuggestion && (
                            <button type="button" data-testid="title-suggestion" onClick={() => setForm({ ...form, title: titleSuggestion })} className="text-[11px] text-[var(--primary)] font-arabic-body mt-1 flex items-center gap-1 hover:underline">
                                <Sparkles className="w-3 h-3" /> {tr("العنوان المقترح:")} {titleSuggestion}
                            </button>
                        )}
                    </div>

                    {/* Description: generated factual draft + seller notes */}
                    <div>
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                            <label className="block text-sm font-arabic font-bold text-[var(--text)]">{t("description")} *</label>
                            <button type="button" data-testid="generate-description" onClick={generateDescription}
                                className="text-[11px] font-arabic font-bold text-[var(--primary)] hover:underline flex items-center gap-1">
                                <Sparkles className="w-3 h-3" /> {tr("توليد الوصف من المواصفات")}
                            </button>
                        </div>
                        <textarea aria-label={tr("ملاحظات البائع (اختياري) — المواصفات تُولّد من الحقول أعلاه")} data-testid="post-description" maxLength={4000} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} onBlur={() => setFieldErrors((e) => ({ ...e, description: form.description.trim().length >= 5 ? undefined : tr("أدخل وصفًا من 5 أحرف على الأقل") }))} rows={4} className={`w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border ${fieldErrors.description ? "border-red-400" : "border-[var(--border)]"} text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body`} placeholder={tr("ملاحظات البائع (اختياري) — المواصفات تُولّد من الحقول أعلاه")} />
                        {fieldErrors.description && <p className="text-[11px] text-[var(--danger)] font-arabic-body mt-1">{fieldErrors.description}</p>}
                    </div>

                    {/* Price: adaptive — jobs/services use the salary/rate
                        composite in the taxonomy box above (item 5/7). */}
                    {["jobs", "services"].includes(form.category) && (
                        <p className="text-[11px] text-[var(--text-muted)] font-arabic-body" data-testid="adaptive-price-note">
                            {form.category === "jobs"
                                ? tr("الراتب يُدخل في مكوّن الراتب ضمن تفاصيل الوظيفة أعلاه")
                                : tr("الأجر يُدخل في مكوّن التسعير ضمن تفاصيل الخدمة أعلاه")}
                        </p>
                    )}
                    {![ "jobs", "services"].includes(form.category) && form.category && (
                        <div data-testid="price-section">
                            <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1.5">
                                {isAuction ? tr("سعر البداية") : t("price")}
                                {country?.currency ? ` (${country.currency})` : ""}
                            </label>
                            {!isAuction && (
                                <div className="flex flex-wrap gap-1.5 mb-2" data-testid="price-mode-selector">
                                    {allowedPriceModes(form.category).map((mode) => (
                                        <button
                                            key={mode}
                                            type="button"
                                            data-testid={`price-mode-${mode}`}
                                            onClick={() => setPriceMode(mode)}
                                            className={`px-3 py-1.5 rounded-full text-xs font-arabic font-bold border transition-all ${priceMode === mode ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}
                                        >
                                            {{ fixed: tr("سعر ثابت"), negotiable: tr("قابل للتفاوض"),
                                               on_request: tr("عند التواصل"), free: tr("مجاني") }[mode]}
                                        </button>
                                    ))}
                                </div>
                            )}
                            {(isAuction || ["fixed", "negotiable"].includes(priceMode)) && (
                                <div className="relative">
                                    <input aria-label={tr("أدخل السعر")} data-testid="post-price" type="number" inputMode="numeric" value={form.price}
                                        onChange={(e) => setForm((f) => ({ ...f, price: e.target.value,
                                            custom_fields: { ...f.custom_fields, starting_bid: undefined, starting_price: undefined } }))}
                                        className={`w-full bg-[var(--surface-elevated)] rounded-xl px-4 py-3 text-base border ${fieldErrors.price ? "border-red-400" : "border-[var(--border)]"} text-[var(--text)] outline-none focus:border-[var(--primary)] font-latin font-bold tracking-wider`}
                                        placeholder={tr("أدخل السعر")} style={{ minHeight: "48px" }} />
                                </div>
                            )}
                            {fieldErrors.price && <p className="text-[11px] text-[var(--danger)] font-arabic-body mt-1">{fieldErrors.price}</p>}
                            {priceHintBusy && <p className="text-[11px] text-[var(--text-muted)] font-arabic-body mt-1">{tr("جارٍ الحساب...")}</p>}
                            {priceHint && !isAuction && (
                                <div data-testid="price-hint" className="mt-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] p-3 text-xs font-arabic-body text-[var(--text-muted)]">
                                    {priceHint.p25 != null ? (
                                        <>
                                            <span>
                                                {tr("إعلانات مشابهة في دولتك:")} {Number(priceHint.p25).toLocaleString()} – {Number(priceHint.p75).toLocaleString()} {country?.currency || ""}
                                                {" "}({tr("الوسيط")} {Number(priceHint.median).toLocaleString()}، {priceHint.sample_size} {tr("إعلان")}
                                                {priceHint.confidence ? `، ${tr("الثقة")}: ${priceHint.confidence}` : ""})
                                            </span>
                                            <button type="button" data-testid="price-hint-apply" onClick={() => setForm({ ...form, price: String(Math.round(priceHint.median)) })} className="ms-2 font-arabic font-bold text-[var(--primary)] hover:underline">
                                                {tr("استخدم الوسيط")}
                                            </button>
                                        </>
                                    ) : tr("لا توجد إعلانات مشابهة كافية في السوق حالياً.")}
                                    {valuationDays && (
                                        <div className="mt-1.5">
                                            <ExpectedDaysLine days={valuationDays} />
                                        </div>
                                    )}
                                </div>
                            )}
                            {!priceHint && valuationDays && !isAuction && (
                                <div data-testid="valuation-days-hint" className="mt-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] p-3 text-xs font-arabic-body text-[var(--text-muted)]">
                                    <ExpectedDaysLine days={valuationDays} />
                                </div>
                            )}
                        </div>
                    )}

                </div>
            )}

            {/* Stage 2 media: same strip as stage 1, add-more inside it */}
            {step === 2 && (
                <div data-testid="media-section" tabIndex={-1} className="bg-[var(--surface)] rounded-3xl p-5 border border-[var(--border)] space-y-4 mt-4">
                    {(form.images || []).length + (form.videos || []).length > 0 && !form.custom_fields?.is_story ? (
                        <details data-testid="media-summary-details">
                            <summary className="font-arabic font-bold text-base text-[var(--text)] cursor-pointer">
                                {t("upload_media")} — {(form.images || []).length} {tr("صورة")} · {(form.videos || []).length} {tr("فيديو")} · {tr("إضافة المزيد")}
                            </summary>
                            <div className="mt-3 space-y-4">
                                {fieldErrors.media && <p className="text-[11px] text-[var(--danger)] font-arabic-body">{fieldErrors.media}</p>}
                                {mediaStrip()}
                            </div>
                        </details>
                    ) : (<>
                    <h2 className="font-arabic font-bold text-lg text-[var(--text)]">{t("upload_media")}</h2>
                    {fieldErrors.media && <p className="text-[11px] text-[var(--danger)] font-arabic-body">{fieldErrors.media}</p>}
                    {mediaStrip()}
                    </>)}
                </div>
            )}

            {/* Stage 2 location + contact summary cards (asked once) */}
            {step === 2 && (
                <div className="bg-[var(--surface)] rounded-3xl p-5 border border-[var(--border)] space-y-4 mt-4">
                    <button type="button" data-testid="location-summary" onClick={() => setLocationOpen((v) => !v)} className="w-full flex items-center justify-between gap-2 text-start">
                        <span className="font-arabic font-bold text-base text-[var(--text)] flex items-center gap-2">
                            <MapPin className="w-4 h-4 text-[var(--primary)]" /> {tr("الموقع")}
                            <span className="text-sm font-arabic-body font-normal text-[var(--text-muted)]">
                                {form.city ? `${form.city}${form.district ? ` — ${form.district}` : ""}` : tr("اختر المدينة")}
                            </span>
                        </span>
                        <ChevronDown className={`w-4 h-4 text-[var(--text-muted)] transition-transform ${locationOpen ? "rotate-180" : ""}`} />
                    </button>
                    {fieldErrors.city && !form.city && <p className="text-[11px] text-[var(--danger)] font-arabic-body">{fieldErrors.city}</p>}
                    {locationOpen && (<>
                    <div className="flex items-center justify-between gap-2">
                        <h2 className="font-arabic font-bold text-lg text-[var(--text)] flex items-center gap-2"><MapPin className="w-4 h-4 text-[var(--primary)]" />{tr(" حدد الموقع")}</h2>
                    </div>
                                        <div>
                        <div className="flex items-center justify-between mb-1.5 gap-2 flex-wrap">
                            <label className="block text-sm font-arabic font-bold text-[var(--text)]">
                                {tr("المدينة")} <span className="text-[var(--danger)]">*</span>
                                {country?.flag && <span className="ms-2 text-[11px] font-normal text-[var(--text-muted)]">({country.flag} {country.name_ar})</span>}
                            </label>
                            <button
                                type="button"
                                data-testid="post-geo-locate-btn"
                                onClick={geoLocateAndFill}
                                disabled={geoBusy}
                                className="text-[11px] font-arabic font-bold text-emerald-600 hover:underline flex items-center gap-1 disabled:opacity-50"
                                title={tr("اقترح المدينة والحي من موقعك الحالي")}
                            >
                                {geoBusy
                                    ? <><span className="inline-block w-3 h-3 border-2 border-emerald-600 border-t-transparent rounded-full animate-spin"></span> {tr("جاري التحديد...")}</>
                                    : <><Locate className="w-3 h-3" /> {tr("استخدم موقعي")}</>}
                            </button>
                        </div>
                        {geoMsg && (
                            <div className="text-[11px] font-arabic-body mb-2 px-2 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                                {geoMsg}
                            </div>
                        )}
                        <LocationPicker cityFirst
                            country={(editId && editCountry) || activeCountryCode || "SA"}
                            value={form.location || {}}
                            onChange={(next) => {
                                // Mirror Arabic city/district snapshots for
                                // drafts/display; submit sends canonical IDs.
                                // Pin defaults to the selected node coords
                                // until the user places it manually.
                                const coords = pinManualRef.current
                                    ? null : selectionCoords(next);
                                setForm((f) => ({
                                    ...f,
                                    location: next,
                                    ...selectionNames(next),
                                    ...(coords ? { lat: coords.lat, lng: coords.lng } : {}),
                                }));
                            }}
                        />
                    </div>

                    <details data-testid="location-pin-details">
                        <summary className="text-xs font-arabic font-bold text-[var(--primary)] cursor-pointer">{tr("تحديد أدق على الخريطة (اختياري)")}</summary>
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-2">{tr("الدبوس اختياري: اضغط على الخريطة أو استخدم زر الموقع الحالي")}</p>
                    <div className="h-64 sm:h-80 rounded-2xl overflow-hidden border border-[var(--border)] mt-2">
                        <MapContainer center={[form.lat || 24.7136, form.lng || 46.6753]} zoom={form.lat ? 14 : 6} className="w-full h-full">
                            <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" attribution='&copy; OpenStreetMap' />
                            <ClickHandler onClick={(latlng) => { pinManualRef.current = true; setForm((f) => ({ ...f, lat: latlng.lat, lng: latlng.lng })); }} />
                            {form.lat && <Marker position={[form.lat, form.lng]} />}
                        </MapContainer>
                    </div>
                    {form.lat && <div className="text-xs text-[var(--success)] font-arabic-body">{tr("✓ تم تحديد الموقع")}</div>}
                    </details>
                    </>)}
                    <button type="button" data-testid="contact-summary" onClick={() => setContactOpen((v) => !v)} className="w-full flex items-center justify-between gap-2 text-start pt-2 border-t border-[var(--border)]">
                        <span className="font-arabic font-bold text-base text-[var(--text)] flex items-center gap-2">
                            <Phone className="w-4 h-4 text-[var(--primary)]" /> {tr("التواصل")}
                            <span className="text-sm font-arabic-body font-normal text-[var(--text-muted)]">
                                {form.show_phone
                                    ? (form.contact_phone_source === "custom"
                                        ? (form.contact_phone || tr("رقم مخصص"))
                                        : tr("رقم حسابي"))
                                    : tr("رقم الهاتف مخفي")}
                            </span>
                        </span>
                        <ChevronDown className={`w-4 h-4 text-[var(--text-muted)] transition-transform ${contactOpen ? "rotate-180" : ""}`} />
                    </button>
                    {contactOpen && (<>
                    <label className="flex items-center gap-2 cursor-pointer">
                        <input data-testid="show-phone-checkbox" type="checkbox" checked={form.show_phone} onChange={(e) => setForm({ ...form, show_phone: e.target.checked })} className="w-4 h-4 accent-[var(--primary)]" />
                        <span className="text-sm font-arabic-body text-[var(--text)]">{t("show_phone")}</span>
                    </label>

                    {/* Optional override phone for this listing (different from account phone).
                        Pre-fills the user's signup phone + shows the correct country code
                        placeholder based on the active country (NOT always +966). */}
                    {(() => {
                        const DIAL_BY_CC = { SA: "+966", AE: "+971", KW: "+965", QA: "+974", BH: "+973", OM: "+968", EG: "+20" };
                        const PLACEHOLDER_BY_CC = {
                            SA: "+966 5X XXX XXXX", AE: "+971 5X XXX XXXX", KW: "+965 XXXX XXXX",
                            QA: "+974 XXXX XXXX", BH: "+973 XXXX XXXX", OM: "+968 XXXX XXXX",
                            EG: "+20 1X XXXX XXXX",
                        };
                        const dial = DIAL_BY_CC[activeCountryCode] || "+966";
                        const ph = PLACEHOLDER_BY_CC[activeCountryCode] || "+9665XXXXXXXX";
                        const accountPhone = user?.phone_full || (user?.country_code && user?.phone ? `${DIAL_BY_CC[user.country_code] || ""}${user.phone}` : "");
                        const canUseAccountPhone = Boolean(user?.phone_verified && accountPhone);
                        // Source is explicit state; switching source never
                        // erases the custom number (closure item 12).
                        const useAccountPhone = () => { if (canUseAccountPhone) setForm({ ...form, contact_phone_source: "account" }); };
                        const useOtherPhone = () => setForm({ ...form, contact_phone_source: "custom",
                            contact_phone: form.contact_phone || dial + " " });
                        const usingOther = form.contact_phone_source === "custom";
                        return (
                            <div>
                                <label className="block text-sm font-arabic-body text-[var(--text-muted)] mb-2">
                                    {tr("رقم التواصل لهذا الإعلان")}
                                </label>
                                <div className="grid grid-cols-2 gap-2 mb-2">
                                    <button
                                        type="button"
                                        data-testid="use-account-phone-btn"
                                        onClick={useAccountPhone}
                                        disabled={!canUseAccountPhone}
                                        className={`rounded-xl py-2.5 px-3 text-xs font-arabic font-bold border-2 transition-all disabled:opacity-50 disabled:cursor-not-allowed ${!usingOther && canUseAccountPhone ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}
                                    >
                                        <Check className="w-3.5 h-3.5 inline-block align-[-2px]" /> {tr("استخدم رقم حسابي")}
                                        {accountPhone && <div className="text-[10px] font-normal opacity-80 mt-0.5" dir="ltr">{accountPhone}</div>}
                                        {!canUseAccountPhone && <div className="text-[10px] font-normal opacity-80 mt-0.5">{tr("يلزم توثيق رقم الحساب أولاً")}</div>}
                                    </button>
                                    <button
                                        type="button"
                                        data-testid="use-other-phone-btn"
                                        onClick={useOtherPhone}
                                        className={`rounded-xl py-2.5 px-3 text-xs font-arabic font-bold border-2 transition-all ${usingOther ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}
                                    >
                                        <Pencil className="w-3.5 h-3.5 inline-block align-[-2px]" /> {tr("استخدم رقم آخر")}
                                    </button>
                                </div>
                                {!canUseAccountPhone && !usingOther && <p className="text-xs font-arabic-body text-amber-700 dark:text-amber-300 mb-2">{tr("وثّق رقمك من الملف الشخصي أو اختر رقمًا مخصصًا لهذا الإعلان")}</p>}
                                {usingOther && (
                                    <div className="flex items-stretch gap-0">
                                        <select
                                            aria-label={tr("مفتاح الدولة")} aria-label={tr("مفتاح الدولة")} aria-label={tr("مفتاح الدولة")} data-testid="contact-phone-dial-select"
                                            value={(form.contact_phone || "").split(" ")[0] || dial}
                                            onChange={(e) => {
                                                const newDial = e.target.value;
                                                const rest = (form.contact_phone || "").split(" ").slice(1).join(" ");
                                                setForm({ ...form, contact_phone: `${newDial} ${rest}`.trim() });
                                            }}
                                            className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-s-xl px-2 py-3 text-sm font-arabic-body cursor-pointer outline-none focus:border-[var(--primary)]"
                                            dir="ltr"
                                        >
                                            {Object.entries(DIAL_BY_CC).map(([cc, d]) => (
                                                <option key={cc} value={d}>{d} ({cc})</option>
                                            ))}
                                        </select>
                                        <input aria-label={ph}
                                            data-testid="contact-phone-input"
                                            type="tel"
                                            inputMode="tel"
                                            dir="ltr"
                                            placeholder={ph}
                                            value={(form.contact_phone || "").split(" ").slice(1).join(" ")}
                                            onChange={(e) => {
                                                const d = (form.contact_phone || "").split(" ")[0] || dial;
                                                setForm({ ...form, contact_phone: `${d} ${e.target.value}`.trim() });
                                            }}
                                            className="flex-1 px-4 py-3 rounded-e-xl bg-[var(--surface-elevated)] border border-s-0 border-[var(--border)] font-arabic-body text-sm outline-none focus:border-[var(--primary)]"
                                        />
                                    </div>
                                )}
                            </div>
                        );
                    })()}

                    </>)}
                    {(disclosureRequired(form.category, form.subcategory,
                        form.custom_fields?.post_type || form.post_type)
                        || form.defects_declaration?.status) && (
                        <div className="mt-4">
                            <DisclosureField category={form.category}
                                declaration={form.defects_declaration}
                                error={fieldErrors.disclosure}
                                onChange={(d) => setForm((f) => ({
                                    ...f, defects_declaration: d }))} />
                        </div>
                    )}
                    {/* Final sweep A: listing mode — standard /
                        barter / rental + short-video flag. Server
                        revalidates combinations; jobs/services/
                        auctions stay standard. */}
                                        {!["jobs", "services", "auctions"].includes(form.category) && (
                        <button type="button" data-testid="price-more-toggle"
                            aria-expanded={priceMoreOpen || (form.listing_mode && form.listing_mode !== "standard") || !!form.min_offer_amount || !!form.short_video?.enabled}
                            onClick={() => setPriceMoreOpen((v) => !v)}
                            className="mt-4 flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--primary)] hover:underline">
                            <ChevronDown className={`w-4 h-4 transition-transform ${(priceMoreOpen || (form.listing_mode && form.listing_mode !== "standard") || !!form.min_offer_amount || !!form.short_video?.enabled) ? "rotate-180" : ""}`} />
                            {tr("خيارات إضافية")} — {tr("مقايضة / إيجار / حد أدنى للعروض / فيديو قصير")}
                        </button>
                    )}
{!["jobs", "services", "auctions"].includes(form.category)
                        && (priceMoreOpen || (form.listing_mode && form.listing_mode !== "standard") || !!form.min_offer_amount || !!form.short_video?.enabled) && (
                        <div data-testid="price-more-panel" className="mt-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic">
                            <label className="block text-sm font-black text-[var(--text)] mb-2">
                                {tr("نوع الإعلان")}
                                <select value={form.listing_mode || "standard"}
                                    onChange={(e) => setForm((f) => ({
                                        ...f, listing_mode: e.target.value,
                                        barter: e.target.value === "barter"
                                            ? (f.barter || { want_category: "", want_text: "", cash_difference: "none" }) : f.barter,
                                        rental_terms: e.target.value === "rental"
                                            ? (f.rental_terms || { min_days: 1, max_days: 30, min_condition_photos: 3 }) : f.rental_terms,
                                    }))}
                                    className="mt-1 w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)]">
                                    <option value="standard">{tr("بيع عادي")}</option>
                                    <option value="barter">{tr("مقايضة — عندي / أريد بدلًا")}</option>
                                    <option value="rental">{tr("إيجار باليوم")}</option>
                                </select>
                            </label>
                            {form.listing_mode === "barter" && (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <label className="block text-sm font-bold text-[var(--text)]">
                                        {tr("أريد بدلًا — الفئة")}
                                        <select required value={form.barter?.want_category || ""}
                                            onChange={(e) => setForm((f) => ({ ...f, barter: { ...f.barter, want_category: e.target.value } }))}
                                            className="mt-1 w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)]">
                                            <option value="">{tr("اختر الفئة")}</option>
                                            {safeCategories.filter((c) => c.key !== "all").map((c) => (
                                                <option key={c.key} value={c.key}>{c.name_ar || c.name_en || c.key}</option>
                                            ))}
                                        </select>
                                    </label>
                                    <label className="block text-sm font-bold text-[var(--text)]">
                                        {tr("فرق نقدي")}
                                        <select value={form.barter?.cash_difference || "none"}
                                            onChange={(e) => setForm((f) => ({ ...f, barter: { ...f.barter, cash_difference: e.target.value } }))}
                                            className="mt-1 w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)]">
                                            <option value="none">{tr("بدون فرق نقدي")}</option>
                                            <option value="pay">{tr("أدفع فرقًا")}</option>
                                            <option value="receive">{tr("أستلم فرقًا")}</option>
                                            <option value="either">{tr("حسب الاتفاق")}</option>
                                        </select>
                                    </label>
                                    <label className="block text-sm font-bold text-[var(--text)] sm:col-span-2">
                                        {tr("أريد بدلًا — الوصف")}
                                        <input aria-label={tr("مثال: دراجة هوائية بحالة ممتازة")} required maxLength={200} value={form.barter?.want_text || ""}
                                            onChange={(e) => setForm((f) => ({ ...f, barter: { ...f.barter, want_text: e.target.value } }))}
                                            placeholder={tr("مثال: دراجة هوائية بحالة ممتازة")}
                                            className="mt-1 w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)]" />
                                    </label>
                                    <p className="text-xs text-[var(--text-muted)] sm:col-span-2">
                                        {tr("عندي: عنوان إعلانك وفئته. السعر تقديري اختياري للمقارنة فقط.")}
                                    </p>
                                </div>
                            )}
                            {form.listing_mode === "rental" && (
                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                    <label className="block text-sm font-bold text-[var(--text)]">
                                        {tr("أقل مدة (أيام)")}
                                        <input type="number" min="1" max="30" value={form.rental_terms?.min_days ?? 1}
                                            onChange={(e) => setForm((f) => ({ ...f, rental_terms: { ...f.rental_terms, min_days: Number(e.target.value) } }))}
                                            className="mt-1 w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)]" />
                                    </label>
                                    <label className="block text-sm font-bold text-[var(--text)]">
                                        {tr("أقصى مدة (أيام)")}
                                        <input type="number" min="1" max="90" value={form.rental_terms?.max_days ?? 30}
                                            onChange={(e) => setForm((f) => ({ ...f, rental_terms: { ...f.rental_terms, max_days: Number(e.target.value) } }))}
                                            className="mt-1 w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)]" />
                                    </label>
                                    <label className="block text-sm font-bold text-[var(--text)]">
                                        {tr("تأمين معلن (اختياري)")}
                                        <input type="number" min="0" value={form.rental_terms?.deposit_amount ?? ""}
                                            onChange={(e) => setForm((f) => ({ ...f, rental_terms: { ...f.rental_terms, deposit_amount: e.target.value === "" ? null : Number(e.target.value) } }))}
                                            className="mt-1 w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)]" />
                                    </label>
                                    <label className="block text-sm font-bold text-[var(--text)]">
                                        {tr("صور حالة مطلوبة")}
                                        <input type="number" min="1" max="10" value={form.rental_terms?.min_condition_photos ?? 3}
                                            onChange={(e) => setForm((f) => ({ ...f, rental_terms: { ...f.rental_terms, min_condition_photos: Number(e.target.value) } }))}
                                            className="mt-1 w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)]" />
                                    </label>
                                    <p className="text-xs text-[var(--text-muted)] col-span-2 sm:col-span-4">
                                        {tr("السعر الذي تدخله هو سعر اليوم. التأمين معلن فقط ويُتفق عليه خارج المنصة — لا نحجز أي مبلغ. أضف صور حالة بعدد كافٍ قبل النشر.")}
                                    </p>
                                </div>
                            )}
                            <label className="flex items-center gap-2 text-sm text-[var(--text)] mt-3">
                                <input type="checkbox" className="w-5 h-5"
                                    checked={Boolean(form.short_video?.enabled)}
                                    onChange={(e) => setForm((f) => ({ ...f, short_video: e.target.checked ? { enabled: true, duration_seconds: f.short_video?.duration_seconds || 30 } : null }))} />
                                {tr("فيديو قصير (حتى ٩٠ ثانية) — يظهر في خلاصة الفيديوهات القصيرة")}
                            </label>
                            {(!form.listing_mode
                                || form.listing_mode === "standard") && (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
                                    <label className="block text-sm font-bold text-[var(--text)]">
                                        {tr("الحد الأدنى للعروض (اختياري)")}
                                        <input aria-label={tr("العروض الأقل تُرفض تلقائيًا")} type="number" min="0"
                                            value={form.min_offer_amount ?? ""}
                                            onChange={(e) => setForm((f) => ({ ...f, min_offer_amount: e.target.value }))}
                                            placeholder={tr("العروض الأقل تُرفض تلقائيًا")}
                                            className="mt-1 w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)]" />
                                    </label>
                                    <label className="block text-sm font-bold text-[var(--text)]">
                                        {tr("ظهور الحد الأدنى")}
                                        <select value={form.min_offer_visibility || "public"}
                                            onChange={(e) => setForm((f) => ({ ...f, min_offer_visibility: e.target.value }))}
                                            className="mt-1 w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)]">
                                            <option value="public">{tr("ظاهر للمشترين")}</option>
                                            <option value="hidden">{tr("مخفي — يُرفض العرض دون كشف المبلغ")}</option>
                                        </select>
                                    </label>
                                </div>
                            )}
                            {form.short_video?.enabled && (
                                <label className="block text-sm font-bold text-[var(--text)] mt-2">
                                    {tr("مدة الفيديو بالثواني")}
                                    <input type="number" min="1" max="90" value={form.short_video.duration_seconds ?? 30}
                                        onChange={(e) => setForm((f) => ({ ...f, short_video: { ...f.short_video, duration_seconds: Number(e.target.value) } }))}
                                        className="mt-1 w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)]" />
                                </label>
                            )}
                        </div>
                    )}
                    {identifierKindFor(form.category) && (
                        <div className="mt-3">
                            <IdentifierField
                                kind={identifierKindFor(form.category)}
                                value={identifierValue}
                                existingMasked={identifierClear ? null
                                    : existingIdentifiers?.[
                                        identifierKindFor(form.category)]?.masked}
                                onClearExisting={() => setIdentifierClear(true)}
                                onChange={(v) => {
                                    setIdentifierValue(v);
                                    if (v) setIdentifierClear(false);
                                }} />
                        </div>
                    )}
                    <div data-testid="readiness-card" className="bg-[var(--surface-elevated)] rounded-xl p-4 mt-4">
                        <h3 className="font-arabic font-bold text-sm text-[var(--text)] mb-2">
                            {tr("جاهزية الإعلان")} — {readiness.filter((r) => r.done && !r.optional).length}/{readiness.filter((r) => !r.optional).length} {tr("عناصر مطلوبة")}
                        </h3>
                        <ul className="text-sm font-arabic-body space-y-1">
                            {readiness.map((r) => (
                                <li key={r.key} className={r.done ? "text-emerald-600" : "text-[var(--text-muted)]"}>
                                    {r.done ? <Check className="w-3.5 h-3.5 inline-block align-[-2px]" /> : <Circle className="w-3.5 h-3.5 inline-block align-[-2px]" />} {r.label}
                                    {r.detail ? ` (${r.detail})` : ""}
                                    {r.optional && !r.done ? ` — ${tr("اختياري")}` : ""}
                                </li>
                            ))}
                        </ul>
                        {Object.values(fieldErrors).filter(Boolean).length > 0 && (
                            <ul data-testid="publish-errors" className="mt-2 text-xs text-[var(--danger)] font-arabic-body space-y-0.5">
                                {Object.values(fieldErrors).filter(Boolean).map((msg, i) => <li key={i}>• {msg}</li>)}
                            </ul>
                        )}
                        <button type="button" data-testid="readiness-more-toggle" aria-expanded={readinessMoreOpen}
                            onClick={() => setReadinessMoreOpen((v) => !v)}
                            className="mt-3 flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--primary)] hover:underline">
                            <ChevronDown className={`w-4 h-4 transition-transform ${readinessMoreOpen ? "rotate-180" : ""}`} />
                            {tr("تفاصيل الظهور والجودة والمخاطر")}
                        </button>
                        {readinessMoreOpen && (<>
                        <button type="button" data-testid="post-discovery-preview" disabled={discoveryBusy || busy} onClick={previewDiscovery} className="mt-3 flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--primary)] hover:underline disabled:opacity-50">
                            {discoveryBusy ? tr("جاري التقييم...") : discovery ? tr("تحديث تقييم الظهور") : tr("تقييم ظهور الإعلان")}
                        </button>
                        {discovery && (
                            <div data-testid="post-discovery-readiness" className="mt-2 text-xs font-arabic-body space-y-0.5">
                                <div className="font-bold text-[var(--text)]">{tr("جاهزية الظهور والاكتشاف")}: {discovery.quality_score ?? ""}</div>
                                {!!discovery.missing?.length && <div className="text-[var(--text-muted)]">{tr("أكمل هذه العناصر")}: {discovery.missing.join(" · ")}</div>}
                                <div className="text-[var(--text-muted)]">{tr("تقييم من حقائق الإعلان الحالية فقط؛ لا يضمن ترتيبًا أو فهرسة.")}</div>
                            </div>
                        )}
                        {/* Batch 3: live quality score + tips while
                            posting/editing; never blocks publish. */}
                        <QualityScorePanel countryCode={activeCountryCode} draft={{
                            title: form.title || "",
                            description: form.description || "",
                            price: form.price ? Number(form.price) : null,
                            category: form.category || "",
                            subcategory: form.subcategory || undefined,
                            custom_fields: form.custom_fields || {},
                            images: form.images || [],
                            city: form.city || undefined,
                            district: form.district || undefined,
                            ...selectionToIds(form.location),
                            post_type: form.custom_fields?.post_type || undefined,
                        }} />
                        {/* Batch 4: pre-publish trust check; advisory,
                            high risk = manual review, never a ban. */}
                        <RiskPreviewPanel countryCode={activeCountryCode} draft={{
                            title: form.title || "",
                            description: form.description || "",
                            price: form.price ? Number(form.price) : null,
                            category: form.category || "",
                            subcategory: form.subcategory || undefined,
                            city: form.city || undefined,
                            images: form.images || [],
                            post_type: form.custom_fields?.post_type || undefined,
                            defects_declaration: form.defects_declaration || undefined,
                            ...(identifierKindFor(form.category) === "imei"
                                && identifierValue.replace(/\D/g, "").length === 15
                                ? { imei: identifierValue.trim() } : {}),
                            ...(identifierKindFor(form.category) === "vin"
                                && identifierValue.trim().length === 17
                                ? { vin: identifierValue.trim() } : {}),
                            ...(editId ? { listing_id: editId } : {}),
                        }} />
                        </>)}
                        <button type="button" data-testid="preview-toggle" onClick={() => setShowPreview((v) => !v)} className="mt-3 flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--primary)] hover:underline">
                            <Eye className="w-3.5 h-3.5" /> {showPreview ? tr("إخفاء المعاينة") : tr("معاينة الإعلان قبل النشر")}
                        </button>
                        {showPreview && (
                            <div data-testid="listing-preview" className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
                                {(form.images || [])[0] && <img src={form.images[0]} alt={form.title || ""} loading="lazy" decoding="async" width={640} height={176} className="w-full h-44 object-cover" />}
                                <div className="p-3 space-y-1">
                                    <div className="font-arabic font-black text-base text-[var(--text)]">{form.title || tr("بدون عنوان")}</div>
                                    <div className="text-sm font-arabic-body text-[var(--text-muted)]">
                                        {pickName(cat)}{form.city ? ` • ${form.city}` : ""}
                                    </div>
                                    <div className="font-arabic font-black text-[var(--primary)]">
                                        {form.category === "jobs"
                                            ? (form.custom_fields?.salary_min || form.custom_fields?.salary_max
                                                ? `${form.custom_fields.salary_min || ""} – ${form.custom_fields.salary_max || ""} ${country?.currency || ""}`
                                                : tr("الراتب عند التواصل"))
                                            : form.category === "services"
                                            ? (form.custom_fields?.rate
                                                ? `${Number(form.custom_fields.rate).toLocaleString()} ${country?.currency || ""}`
                                                : tr("الأجر عند التواصل"))
                                            : priceMode === "free" ? tr("مجاني")
                                            : priceMode === "on_request" ? tr("السعر عند التواصل")
                                            : form.price ? `${Number(form.price).toLocaleString()} ${country?.currency || form.currency}${priceMode === "negotiable" ? ` (${tr("قابل للتفاوض")})` : ""}`
                                            : tr("السعر مطلوب")}
                                    </div>
                                    <p className="text-sm font-arabic-body text-[var(--text-muted)] line-clamp-3">{form.description}</p>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}

            <div className="mt-6"><SafetyNotice testId="posting-safety-notice" /></div>
            {/* Sticky stage bar: readiness + publish (stage 2) */}
            <div className="flex justify-between items-center gap-2 mt-6 sticky bottom-20 sm:bottom-6 bg-[var(--bg)]/80 backdrop-blur p-2 -mx-3 sm:mx-0 z-10">
                {step === 1 ? (
                    <>
                        <span className="text-xs text-[var(--text-muted)] font-arabic-body">
                            {form.category ? pickName(cat) : tr("اختر فئة أو ارفع صورة للبدء")}
                        </span>
                        <button
                            data-testid="continue-no-photos-btn"
                            disabled={!form.category
                                || (["jobs", "services"].includes(form.category) && !form.custom_fields?.post_type)
                                || (!form.custom_fields?.is_story && cat?.subcategories?.length && !form.subcategory)}
                            onClick={() => setStep(2)}
                            className="px-6 py-2.5 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-bold font-arabic disabled:opacity-40 flex items-center gap-1.5 text-sm hover:bg-[var(--primary-hover)]"
                        >
                            {tr("متابعة بلا صور")} <ChevronLeft className="w-4 h-4" />
                        </button>
                    </>
                ) : (
                    <>
                        {!editId ? (
                            <button data-testid="step-back-btn" onClick={() => setStep(1)} className="px-5 py-2.5 rounded-full bg-[var(--surface-elevated)] text-[var(--text)] font-bold font-arabic flex items-center gap-1.5 text-sm">
                                <ChevronRight className="w-4 h-4" /> {t("back")}
                            </button>
                        ) : <span />}
                        <span data-testid="readiness-count" className="text-xs font-arabic-body text-[var(--text-muted)]">
                            {readiness.filter((r) => r.done && !r.optional).length}/{readiness.filter((r) => !r.optional).length} {tr("عناصر مطلوبة")}
                        </span>
                        <div className="flex items-center gap-2">
                            <button data-testid="submit-listing-btn" disabled={busy} onClick={submit} className="px-6 py-2.5 rounded-full bg-[var(--success)] text-white font-bold font-arabic disabled:opacity-40 flex items-center gap-1.5 text-sm hover:opacity-90">
                                <Check className="w-4 h-4" /> {busy ? t("loading") : (editId ? tr("حفظ التعديلات") : t("publish"))}
                            </button>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}

function ClickHandler({ onClick }) {
    useMapEvents({ click: (e) => onClick(e.latlng) });
    return null;
}

function EntryCard({ icon: Icon, label, sub, color, accent, border, onClick, testId }) {
    return (
        <button
            type="button"
            data-testid={testId}
            onClick={onClick}
            className={`relative overflow-hidden rounded-2xl border-2 ${border} bg-gradient-to-br ${color} p-4 text-start aspect-[5/4] flex flex-col justify-between hover:scale-[1.02] hover:shadow-lg transition-all`}
        >
            <div className={`w-11 h-11 rounded-2xl bg-white/70 dark:bg-black/30 flex items-center justify-center shadow-sm`}>
                <Icon className={`w-6 h-6 ${accent}`} />
            </div>
            <div>
                <h3 className={`font-arabic font-black text-base ${accent} mb-0.5`}>{label}</h3>
                <p className="text-[11px] text-[var(--text-muted)] font-arabic-body line-clamp-1">{sub}</p>
            </div>
        </button>
    );
}
