// PostScreen — full rebuild matching web /app/frontend/src/pages/PostListing.js
// Supports: category picker, dynamic category fields, city+district pickers,
// multi-image upload, AI autofill, location pin, edit mode.
import { useEffect, useMemo, useState, useRef } from "react";
import { showFeedback } from "../feedbackStore";
import { toLatinDigits } from "../latinDigits";
import { View, Text, TextInput, ScrollView, TouchableOpacity, Pressable, StyleSheet, Image, ActivityIndicator, Modal, FlatList, KeyboardAvoidingView, Platform, I18nManager, AppState } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Sparkles, Camera, ImageIcon, MapPin, X, Check, ChevronLeft, ChevronRight, ChevronDown, Search, Video as VideoIcon, Play, Clapperboard, Gavel, Eye, Trash2, RotateCcw, Film, TrendingUp, TriangleAlert, Circle, ChevronUp, Phone } from "lucide-react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as ImagePicker from "expo-image-picker";
import * as DocumentPicker from "expo-document-picker";
import { VideoView, useVideoPlayer } from "expo-video";
import * as Location from "expo-location";
import DateTimePicker from "@react-native-community/datetimepicker";
import { CategoryIcon } from "../categoryIcons";
import { SortableImages } from "../components/ui/SortableImages";
import api, { formatApiError } from "../api";
import { privacyRegionsOf } from "../privacyAck";

// FlatList perf defaults — defined once at module scope.
const FLAT_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
};
import { maybeRequestRatingAfterSuccess } from "../ratingPrompt";
import { useI18n } from "../I18nContext";
import { useCountry } from "../CountryContext";
import { useAuth } from "../AuthContext";
import { useThemeMode } from "../ThemeContext";
import { colors, radius, shadow } from "../theme";
import TaxonomyFieldsMobile, { missingRequiredField, missingRequiredFields } from "../components/TaxonomyFieldsMobile";
import { POST_STEP_KEYS, migrateWizardStep, stepPartForField } from "../pickerFields";
import { categoriesFromPayload } from "../filterFields";
import { LIQUID_MOTION, hexWithAlpha } from "../motionMath";
import { DuplicateWarningPanelMobile, QualityScorePanelMobile } from "../components/SellerOpsBitsMobile";
import {
  DisclosureFieldMobile, IdentifierFieldMobile, RiskPreviewMobile,
} from "../components/TrustBitsMobile";
import { AdjacentModeFieldMobile } from "../components/AdjacentBitsMobile";
import { MinOfferFieldMobile } from "../components/TrustSweepBitsMobile";
import {
  declarationError, disclosureRequired, identifierKindFor,
} from "../trust";
import { trackEvent } from "../analytics";
import { sanitizeCaptionUrl } from "../captions";
import { validateAsset } from "../mediaCompression";
import { resizeImageAsset, aiImageAsset } from "../mediaResize";
import { majorToMinor } from "../currency";
import { uploadSignedUri } from "../signedUpload";
import { enqueueSyncTask } from "../syncWiring";
import { putMediaBlobFromUri } from "../mediaBlobStore";
import { makeIdempotencyKey } from "../syncEngine";
import { createPendingAction, PENDING_ACTION_KEY } from "../guestGate";
import SafetyNoticeMobile from "../components/SafetyNoticeMobile";
import MediaStorageCapsMobile from "../components/MediaStorageCapsMobile";
import { hapticSelection, hapticSuccess, hapticError } from "../haptics";
import { ButtonProgressBar, Select, useReducedMotion } from "../components/ui";
import LocationPicker, { selectionIds, selectionPathLabel, selectionFromPath, fetchSelectionById, resolveLegacySelection } from "../components/LocationPicker";
import ListingMap from "../components/ListingMap";
import { DIAL_CODES, allowedPriceModes, buildDraftPayload, coerceTaxonomyPatch, contactFormFields, droppedFieldLabels, formFromDraft, fullCustomPhone, generatedDescription, isMeaningfulDraft, makeClientId, nextPostingSection, normalizeSearchText, preparePostingCategories, preserveCompatibleFields, priceModeOf, readinessItems, sellerTypeDefault, suggestedTitle, validateAiFieldSuggestion, visibleFieldErrors } from "../postingJourney";
// --- watch-0457 hardening helpers (correct-data behaviour preserved) ---
const recOf = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const arrOf = (v) => (Array.isArray(v) ? v : []);
const textOf = (v, cap = 200) => (typeof v === "string" || typeof v === "number"
  ? String(v).replace(/[\u0000-\u001F\u007F]/g, " ").slice(0, cap) : "");
const finiteOf = (v, fb = 0) => { const n = Number(v); return Number.isFinite(n) ? n : fb; };
const clampOf = (v, lo, hi) => Math.min(hi, Math.max(lo, finiteOf(v, lo)));
const countOf = (v) => Math.round(clampOf(v, 0, 1000000000));
const pctOf = (v) => Math.round(clampOf(v, 0, 100));
const moneyOf = (v) => { const n = Number(String(v ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 1000000000000) : null; };
const idOf = (v) => { const s = textOf(v, 128).trim(); return s && !/[\s/\\?#]/.test(s) ? s : ""; };
const encId = (v) => encodeURIComponent(idOf(v));
const langOf = (v) => (["ar","en","fr","tr","hi","ur","bn","auto"].includes(v) ? v : "ar"); // language whitelist
const dateTextOf = (v) => { // invalid date: no display
  if (!v) return ""; const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
};
const rowsOf = (v, key = "id") => { // non-array/null-row/duplicate/missing-id sanitization
  const seen = new Set(); const out = [];
  for (const row of arrOf(v)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const k = idOf(row[key]);
    if (!k || seen.has(k)) continue; seen.add(k);
    out.push(row); if (out.length >= 500) break;
  }
  return out;
};
const stringsOf = (v, cap = 128) => { // deduped capped string list
  const seen = new Set(); const out = [];
  for (const x of arrOf(v)) { const s = textOf(x, cap).trim();
    if (s && !seen.has(s)) { seen.add(s); out.push(s); } if (out.length >= 100) break; }
  return out;
};
const tOf = (fn) => (typeof fn === "function"
  ? (s) => { try { const r = fn(s); return typeof r === "string" ? r : textOf(s, 500); } catch { return textOf(s, 500); } }
  : (s) => textOf(s, 500));
const fnOf = (fn) => (typeof fn === "function" ? fn : () => {});
const labelOf = (map, key, fallback = "") => // whitelist: unknown never rendered raw
  (Object.prototype.hasOwnProperty.call(recOf(map), key) ? textOf(map[key], 200) : fallback);
const paletteOf = (p) => ({ ...recOf(colors), ...recOf(p) });
const insetsOf = (v) => { const r = recOf(v); return {
  top: clampOf(r.top, 0, 200), bottom: clampOf(r.bottom, 0, 200),
  left: clampOf(r.left, 0, 200), right: clampOf(r.right, 0, 200) }; };
const safeParse = (v, fallback) => { // corrupt storage: fallback, never throw
  try { const r = JSON.parse(textOf(v, 2000000) || "null"); return r ?? fallback; }
  catch { return fallback; }
};
const detailOf = (e) => textOf(recOf(recOf(recOf(e).response).data).detail, 500); // safe error, no raw e.response
const detailRecOf = (e) => recOf(recOf(recOf(recOf(e).response).data).detail);
const statusOf = (e) => countOf(recOf(recOf(e).response).status);
const urlOf = (v) => { // scheme whitelist: unknown never opened raw
  const u = textOf(v, 2048).trim();
  return /^(https?:\/\/|tel:|mailto:)/i.test(u) ? u : "";
};
const safeOpen = (linking, v) => {
  const u = urlOf(v); if (!u) return Promise.resolve(false);
  try { return Promise.resolve(linking?.openURL?.(u)).then(() => true).catch(() => false); }
  catch { return Promise.resolve(false); }
};
// double-tap guard: same action key inside the window is dropped
const lastTapAt = new Map();
const tapGuard = (key, ms = 600) => {
  const now = Date.now();
  if (now - (lastTapAt.get(key) || 0) < ms) return false;
  lastTapAt.set(key, now); return true;
};
let lastNavAt = 0; let lastNavKey = "";
const goNav = (navigation, route, params) => { // route whitelist + double-tap nav guard
  if (!NAV_ROUTES.includes(route)) return;
  const now = Date.now(); const k = route + JSON.stringify(recOf(params));
  if (k === lastNavKey && now - lastNavAt < 600) return;
  lastNavKey = k; lastNavAt = now;
  try { navigation?.navigate?.(route, params); } catch {}
};

const NAV_ROUTES = ["Login"];
const safeShadow = { card: {}, cardLarge: {}, ...recOf(shadow) };

// Identifiers are publish-time only: a full VIN/IMEI typed into a
// spec field must never persist in the local draft snapshot.
function snapshotForm(form) {
  const { vin, imei, ...cf } = form?.custom_fields || {};
  return { ...form, custom_fields: cf };
}

// Auction publish contract: explicit `auction` object in integer minor
// units (form major values at the ISO scale of the form currency --
// x1000 for KWD/BHD/OMR) with the chosen duration resolved to
// an ends_at epoch-ms. Computed at publish time only — the draft keeps
// storing the raw form/custom_fields exactly as before.
const auctionMinorOf = (v, currency) => {
  const text = typeof v === "number" ? String(v) : textOf(v, 30).trim();
  if (!/^\d+(\.\d{1,3})?$/.test(text)) return null;
  const minor = majorToMinor(Number(text), currency || "SAR");
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
};
function auctionPublishPayload(form, now = Date.now()) {
  const cf = recOf(form?.custom_fields);
  const isAuction = form?.format === "auction" || cf.is_auction
    || form?.category === "auctions";
  if (!isAuction) return null;
  const durationDays = { "1_day": 1, "3_days": 3, "5_days": 5, "7_days": 7 }[
    textOf(cf.auction_duration, 32)];
  let endsAt = null;
  if (cf.auction_duration === "custom_date" || (!durationDays && cf.end_date)) {
    const end = new Date(textOf(cf.end_date, 64).replace(" ", "T"));
    if (Number.isFinite(end.getTime())) endsAt = end.getTime();
  }
  if (endsAt == null) endsAt = now + (durationDays || 7) * 86400e3;
  return {
    start_price_minor: auctionMinorOf(form.price || cf.starting_price || cf.starting_bid, form.currency),
    min_increment_minor: auctionMinorOf(cf.min_increment || cf.bid_increment, form.currency),
    buy_now_price_minor: auctionMinorOf(cf.buy_now_price, form.currency),
    reserve_price_minor: auctionMinorOf(cf.reserve_price, form.currency),
    ends_at: endsAt,
  };
}

export default function PostScreen({
  navigation,
  route
}) {
  const i18n = recOf(useI18n()); const t = tOf(i18n.t); const lang = langOf(i18n.lang);
  const themeCtx = recOf(useThemeMode()); const palette = paletteOf(themeCtx.palette);
const s = makeStyles(palette);
  const reducedMotion = useReducedMotion();
  
  const country = recOf(recOf(useCountry()).current);
  const user = recOf(useAuth()).user || null;
  const insets = insetsOf(useSafeAreaInsets());
  const routeParams = recOf(recOf(route).params);
  // Deep-link query form (/post?edit=) arrives as params.edit;
  // in-app navigation uses editId. Accept both.
  const editId = idOf(routeParams.editId) || idOf(routeParams.edit);
  const prefillCategory = idOf(routeParams.category);
  const prefillSub = idOf(routeParams.sub);
  const prefillTitle = typeof routeParams.q === "string"
    ? routeParams.q.trim().slice(0, 200) : "";
  const resumeDraftId = idOf(routeParams.draft);
  const prefillVideo = routeParams.video === true || routeParams.video === "1";
  const [categories, setCategories] = useState([]);
  const [catsState, setCatsState] = useState("loading"); // loading|ready|error
  const [catsRetry, setCatsRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [uploadingModel, setUploadingModel] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [err, setErr] = useState("");
  const [qualityWarnings, setQualityWarnings] = useState([]);
  const [discovery, setDiscovery] = useState(null);
  const [discoveryBusy, setDiscoveryBusy] = useState(false);
  const [drafts, setDrafts] = useState([]);
  const [draftMeta, setDraftMeta] = useState(null); // {id, version, kind, clientDraftId}
  const [draftStatus, setDraftStatus] = useState("idle"); // idle|saving|saved|local|conflict|error
  const [conflictDraft, setConflictDraft] = useState(null);
  const [lastCategory, setLastCategory] = useState(null);
  const [fieldErrors, setFieldErrors] = useState({});
  // Design §9: no red on open — errors surface after a publish
  // attempt, or after leaving a field the seller touched.
  const [publishAttempted, setPublishAttempted] = useState(false);
  const [touchedFields, setTouchedFields] = useState([]);
  const shownErrors = visibleFieldErrors(fieldErrors, publishAttempted, touchedFields);
  const resetErrorGate = () => { setPublishAttempted(false); setTouchedFields([]); setFieldErrors({}); };
  // Live revalidation after an attempt (fixed fields clear). The
  // effect lives with the other hooks, before the guest return;
  // collectErrors itself is defined below and reached via ref.
  const collectErrorsRef = useRef(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [readinessOpen, setReadinessOpen] = useState(false);
  const [mediaJobs, setMediaJobs] = useState([]); // per-file upload state + retry
  const [aiReview, setAiReview] = useState(null); // 3F: suggestions, apply on tap
  const [hydrated, setHydrated] = useState(false);
  const scrollRef = useRef(null);
  const sectionY = useRef({});
  const titleRef = useRef(null);
  const descRef = useRef(null);
  const formRef = useRef(null);
  const stepRef = useRef(1);
  const draftMetaRef = useRef(null);
  const saveChainRef = useRef(Promise.resolve());
  const persistDraftRef = useRef(null);
  const draftDirtyRef = useRef(false);
  const publishKeyRef = useRef(null);
  const defaultsAppliedRef = useRef(false);
  const sellerDefaultForRef = useRef("");
  const originalCfRef = useRef(null);
  const listingFormRef = useRef(null);
  const aiReviewRef = useRef(null);
  const startedRef = useRef(false);
  const funnel = (event, categoryKey) => {
    trackEvent(event, { category: categoryKey || formRef.current?.category || undefined,
      country_code: country?.code || undefined });
  };
  const suppressAutosaveRef = useRef(true);
  const [form, setForm] = useState({
    category: "",
    subcategory: "",
    title: "",
    description: "",
    price: "",
    currency: country?.currency_code || "SAR",
    custom_fields: {},
    images: [],
    videos: [],
    video_captions: [],
    city: "",
    district: "",
    region: "",
    format: null,
    region_id: null,
    city_id: null,
    district_id: null,
    location_id: null,
    location: {},
    lat: null,
    lng: null,
    show_phone: true,
    // Phase 2: phone source. "account" = use user.phone_full; "custom" = use
    // a different number entered just for this listing.
    phone_source: "account",
    custom_phone: "",
    custom_phone_country: country?.code || "SA",
    // Batch 4: mandatory defect declaration (draft-autosaved).
    // IMEI/VIN are publish-time only — separate state below.
    defects_declaration: null,
    listing_mode: "standard", barter: null, giveaway: null,
    min_offer_amount: "", min_offer_visibility: "public",
    rental_terms: null, short_video: null
  });
  // One scrollable screen: no step gating. `step` survives only as
  // the draft-storage value (1 = no category yet, 2 = details shown)
  // so older builds restore the same draft sensibly.
  const step = form.category || editId ? 2 : 1;
  // 6-step journey: photos, category, details, price+location,
  // title+description, contact+review. Draft step 1/2 kept.
  const [wizardStep, setWizardStepRaw] = useState(0);
  const wizardRef = useRef(0);
  const setWizardStep = (v) => setWizardStepRaw(prev => {
    const next = typeof v === "function" ? v(prev) : v;
    const clamped = Number.isInteger(next)
      ? Math.min(5, Math.max(0, next)) : prev;
    wizardRef.current = clamped;
    return clamped;
  });
  const [identifierValue, setIdentifierValue] = useState("");
  const [identifierClear, setIdentifierClear] = useState(false);
  const [existingIdentifiers, setExistingIdentifiers] = useState(null);
  const originalDisclosureRef = useRef(null);

  const blankForm = () => ({
    category: "", subcategory: "", title: "", description: "", price: "",
    currency: country?.currency_code || "SAR", custom_fields: {},
    images: [], videos: [], video_captions: [], city: "", district: "", region: "", format: null,
    region_id: null, city_id: null, district_id: null, location_id: null,
    location: {}, lat: null, lng: null, show_phone: true,
    phone_source: "account", custom_phone: "",
    custom_phone_country: country?.code || "SA",
    defects_declaration: null,
    listing_mode: "standard", barter: null, giveaway: null,
    min_offer_amount: "", min_offer_visibility: "public",
    rental_terms: null, short_video: null,
  });
  const localKey = user?.id
    ? `hp_post_draft:${user.id}:${country?.code || "SA"}:${editId ? `edit:${editId}` : "create"}`
    : null;
  const lastCatKey = user?.id ? `hp_post_last_category:${user.id}:${country?.code || "SA"}` : null;
  const lastContactKey = user?.id ? `hp_post_last_contact:${user.id}:${country?.code || "SA"}` : null;
  const lastSavedRef = useRef("");
  useEffect(() => { formRef.current = form; }, [form]);
  useEffect(() => {
    if (publishAttempted && collectErrorsRef.current) {
      setFieldErrors(collectErrorsRef.current());
    }
  }, [form, publishAttempted]);
  useEffect(() => { stepRef.current = step; }, [step]);
  useEffect(() => { draftMetaRef.current = draftMeta; }, [draftMeta]);
  useEffect(() => { aiReviewRef.current = aiReview; }, [aiReview]);
  useEffect(() => {
    if (!user?.id || startedRef.current) return;
    startedRef.current = true;
    funnel("posting_started");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const resolveFormLocation = (nextForm) => {
    if (Object.keys(nextForm.location || {}).length) return;
    const cc = country?.code || "SA";
    const id = nextForm.location_id || nextForm.district_id || nextForm.city_id;
    const apply = sel => {
      if (!sel || !Object.keys(sel).length) return;
      const ids = selectionIds(sel);
      setForm(f => (f.city_id === nextForm.city_id && f.location_id === nextForm.location_id)
        ? { ...f, location: sel, city: f.city || ids.city, district: f.district || ids.district,
            region_id: f.region_id || ids.region_id, city_id: f.city_id || ids.city_id,
            district_id: f.district_id || ids.district_id, location_id: f.location_id || ids.location_id }
        : f);
    };
    if (id) fetchSelectionById(id, cc, lang).then(apply).catch(() => {});
    else if (nextForm.city || nextForm.district) {
      resolveLegacySelection({ country: cc, lang, city: nextForm.city, district: nextForm.district })
        .then(apply).catch(() => {});
    }
  };

  const applyDraft = (draft, baseForm) => {
    const next = formFromDraft(draft, baseForm || blankForm());
    const meta = { id: draft.id, version: draft.version || 1, kind: draft.kind || "create",
      clientDraftId: draft.client_draft_id || null };
    suppressAutosaveRef.current = true;
    setForm(next);
    setDraftMeta(meta); draftMetaRef.current = meta;
    const nextStep = draft.step === "2" || next.category ? 2 : 1;
    stepRef.current = nextStep;
    const savedWizard = draft.ai_state?.mobile?.wizard_step
      ?? draft.ai_state?.web?.wizard_step;
    const savedSteps = draft.ai_state?.mobile?.wizard_steps
      ?? draft.ai_state?.web?.wizard_steps;
    setWizardStep(Number.isInteger(savedWizard)
      ? (savedSteps === 6 ? Math.min(5, savedWizard)
        : migrateWizardStep(savedWizard))
      : next.category ? 2 : 0);
    publishKeyRef.current = draft.ai_state?.publish_key || publishKeyRef.current;
    if (draft.ai_state?.ai_review) setAiReview(draft.ai_state.ai_review);
    lastSavedRef.current = JSON.stringify(buildDraftPayload(next, nextStep, country?.code,
      { publishKey: publishKeyRef.current, aiReview: draft.ai_state?.ai_review || null, wizardStep: wizardRef.current }));
    setDraftStatus("saved");
    funnel("draft_resumed", next.category);
    setConflictDraft(null);
    resolveFormLocation(next);
    setTimeout(() => { suppressAutosaveRef.current = false; }, 0);
    return next;
  };

  const loadDrafts = async () => {
    try {
      const { data } = await api.get("/users/me/listing-drafts");
      const rows = rowsOf(recOf(data).drafts);
      setDrafts(rowsOf(rows));
      return rows;
    } catch (_) { setDrafts([]); return []; }
  };

  // Hydration: local snapshot first (kill/offline resume), server draft
  // list for the resume banner, edit draft over the live listing.
  useEffect(() => {
    if (!user?.id) return;
    let alive = true;
    (async () => {
      suppressAutosaveRef.current = true;
      const rows = await loadDrafts();
      if (!alive) return;
      let local = null;
      try { local = safeParse(await AsyncStorage.getItem(localKey), null); } catch (_) {}
      if (editId) {
        const editDraft = rows.find(d => d.kind === "edit" && d.listing_id === editId);
        try {
          const { data } = await api.get(`/listings/${encId(editId)}`);
          if (!alive || !data || typeof data !== "object") return;
          const listingForm = {
            ...blankForm(), ...data,
            images: Array.isArray(data.images) ? data.images : [],
            videos: Array.isArray(data.videos) ? data.videos : [],
            video_captions: Array.isArray(data.video_captions) ? data.video_captions.slice(0, 5) : [],
            custom_fields: data.custom_fields && typeof data.custom_fields === "object" ? data.custom_fields : {},
            price: data.price === null || data.price === undefined ? "" : String(data.price),
            format: data.listing_format && data.listing_format !== "standard"
              ? data.listing_format
              : data.custom_fields?.is_story ? "story"
              : data.custom_fields?.is_auction || data.category === "auctions" ? "auction" : null,
            // Never reset an existing listing's contact on an unrelated edit.
            ...contactFormFields(data),
            location: Array.isArray(data.location_path) && data.location_path.length
              ? selectionFromPath(data.location_path, lang) : {},
            defects_declaration: ["none_declared", "has_defects"]
              .includes(data.disclosure?.status)
              ? { status: data.disclosure.status,
                  items: data.disclosure.items || [] }
              : null,
            listing_mode: data.listing_mode || "standard",
            min_offer_amount: data.min_offer_amount ?? "",
            min_offer_visibility: data.min_offer_visibility || "public",
            barter: data.barter || null,
            rental_terms: data.rental_terms || null,
            short_video: data.short_video || null,
          };
          setExistingIdentifiers(data.identifiers || null);
          originalDisclosureRef.current = {
            category: data.category || "",
            subcategory: data.subcategory || "",
            answered: Boolean(listingForm.defects_declaration),
          };
          listingFormRef.current = listingForm;
          originalCfRef.current = { ...(data.custom_fields || {}) };
          if (editDraft) applyDraft(editDraft, listingForm);
          else if (local?.form && local?.meta?.kind === "edit") {
            setForm({ ...listingForm, ...local.form });
            setDraftMeta(local.meta); draftMetaRef.current = local.meta;
            publishKeyRef.current = local.publishKey || null;
            if (local.aiReview) setAiReview(local.aiReview);
            setDraftStatus("local");
            funnel("draft_resumed", local.form?.category);
            lastSavedRef.current = "";
          } else {
            setForm(listingForm);
            stepRef.current = 2;
            lastSavedRef.current = JSON.stringify(buildDraftPayload(listingForm, 2, country?.code));
            resolveFormLocation(listingForm);
          }
        } catch (e) {
          // S21: edit draft resumes from the local snapshot offline.
          if (alive && local?.form) {
            setForm({ ...blankForm(), ...local.form });
            setDraftMeta(local.meta || null); draftMetaRef.current = local.meta || null;
            publishKeyRef.current = local.publishKey || null;
            if (local.aiReview) setAiReview(local.aiReview);
            stepRef.current = 2;
            setDraftStatus("local");
            lastSavedRef.current = "";
            funnel("draft_resumed", local.form?.category);
          } else if (alive) setErr(formatApiError(e) || t("تعذر تحميل الإعلان"));
        }
      } else {
        // Smart defaults (never overwrite): last contact + profile city.
        let base = blankForm();
        let lastContact = null;
        try {
          lastContact = safeParse(await AsyncStorage.getItem(lastContactKey), null);
          if (lastContact) base = { ...base, ...contactFormFields(lastContact),
            custom_phone: lastContact.custom_phone || base.custom_phone,
            custom_phone_country: lastContact.custom_phone_country || base.custom_phone_country };
          const lastCat = safeParse(await AsyncStorage.getItem(lastCatKey), null);
          if (alive && lastCat?.category) setLastCategory(lastCat);
        } catch (_) {}
        if (user.country_code === country?.code || !user.country_code) {
          if (user.city_id || user.location_id || user.city) {
            base = { ...base, city: user.city || "", city_id: user.city_id || null,
              location_id: user.location_id || user.city_id || null };
          }
          // Last-contact choice beats profile show_phone (item 18).
          if (typeof user.show_phone === "boolean" && !local?.form
              && typeof lastContact?.show_phone !== "boolean") {
            base.show_phone = user.show_phone;
          }
        }
        if (local?.form && isMeaningfulDraft(local.form)) {
          const restored = { ...base, ...local.form };
          setForm(restored);
          setDraftMeta(local.meta || null); draftMetaRef.current = local.meta || null;
          publishKeyRef.current = local.publishKey || null;
          if (local.aiReview) setAiReview(local.aiReview);
          funnel("draft_resumed", restored.category);
          const restoredStep = local.step === 2 || restored.category ? 2 : 1;
          stepRef.current = restoredStep;
          setWizardStep(Number.isInteger(local.wizardStep)
            ? (local.wizardSteps === 6 ? Math.min(5, local.wizardStep)
              : migrateWizardStep(local.wizardStep))
            : restored.category ? 2 : 0);
          setDraftStatus(local.meta?.id ? "saved" : "local");
          lastSavedRef.current = local.meta?.id
            ? JSON.stringify(buildDraftPayload(restored, restoredStep, country?.code)) : "";
          resolveFormLocation(restored);
        } else {
          setForm(base);
          resolveFormLocation(base);
        }
      }
      if (alive) {
        setHydrated(true);
        setTimeout(() => { suppressAutosaveRef.current = false; }, 0);
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, editId, country?.code]);

  // Country switch: drafts/defaults are country-scoped; start clean for
  // the new marketplace (server list reloads in hydration above).
  const prevCountryRef = useRef(country?.code);
  useEffect(() => {
    if (prevCountryRef.current && country?.code && prevCountryRef.current !== country.code && !editId) {
      suppressAutosaveRef.current = true;
      setDraftMeta(null); draftMetaRef.current = null;
      setConflictDraft(null); setDraftStatus("idle");
      publishKeyRef.current = null; defaultsAppliedRef.current = false;
    }
    if (country?.code) prevCountryRef.current = country.code;
  }, [country?.code, editId]);

  useEffect(() => {
    let alive = true;
    setCatsState((prev) => (prev === "ready" ? prev : "loading"));
    api.get("/meta/categories", { params: { lang } })
      .then(({ data }) => {
        if (!alive) return;
        const items = preparePostingCategories(
          rowsOf(categoriesFromPayload(data), "key"),
          { yesLabel: t("نعم"), noLabel: t("لا") });
        setCategories(items);
        setCatsState(items.length ? "ready" : "error");
      })
      .catch(() => { if (alive) setCatsState("error"); });
    return () => { alive = false; };
  }, [lang, country?.code, catsRetry]);

  // Post-738 parity (web #737): /post?category=&sub=&q= preselects
  // classification + title, /post?draft= resumes THAT draft,
  // /post?video=1 opens story format. Applied once, only into an
  // untouched form -- a resumed draft or edit always wins.
  const prefillDoneRef = useRef(false);
  useEffect(() => {
    if (prefillDoneRef.current || !hydrated || editId) return;
    if (!prefillCategory && !prefillTitle && !resumeDraftId && !prefillVideo) {
      prefillDoneRef.current = true; return;
    }
    if (resumeDraftId) {
      const draft = drafts.find((d) => String(d.id) === resumeDraftId);
      if (!draft) return; // drafts list may still be loading
      prefillDoneRef.current = true;
      if (!form.category && !form.title) applyDraft(draft);
      return;
    }
    if (prefillCategory && !categories.length) return;
    prefillDoneRef.current = true;
    if (form.category || form.title) return;
    const match = categories.find((c) => c.key === prefillCategory);
    const sub = match && (match.subcategories || [])
      .some((x) => x.key === prefillSub) ? prefillSub : "";
    setForm((f) => (f.category || f.title ? f : {
      ...f,
      ...(match ? { category: match.key, subcategory: sub } : {}),
      ...(prefillTitle ? { title: prefillTitle } : {}),
      ...(prefillVideo ? { format: "story",
        custom_fields: { ...f.custom_fields, is_story: true } } : {}),
    }));
    if (match) setWizardStep(2);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, categories, drafts, editId]);

  // seller_type suggested from account type once per category, only when empty.
  useEffect(() => {
    if (!hydrated || form.category !== "cars") return;
    if (sellerDefaultForRef.current === form.category) return;
    sellerDefaultForRef.current = form.category;
    if (!form.custom_fields?.seller_type) {
      setForm(f => f.custom_fields?.seller_type ? f
        : { ...f, custom_fields: { ...f.custom_fields, seller_type: sellerTypeDefault(user) } });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, form.category]);

  const persistDraft = (opts = {}) => {
    const run = async () => {
      const currentForm = formRef.current;
      let meta = draftMetaRef.current;
      if (!currentForm || !user?.id) return null;
      if (!meta?.id && !isMeaningfulDraft(currentForm) && !opts.createEvenIfEmpty) return null;
      if (conflictDraft && !opts.force) return null;
      // Mint client_draft_id BEFORE the create attempt and keep it
      // in meta: an offline-queued draft_save (and every retry)
      // carries the same id, so the idempotent create can never
      // fork a second draft for one local draft.
      let clientDraftId = meta?.clientDraftId || null;
      if (!meta?.id && !clientDraftId) {
        clientDraftId = makeClientId("mobile-draft");
        meta = { id: null, version: null, kind: editId ? "edit" : "create", clientDraftId };
        setDraftMeta(meta); draftMetaRef.current = meta;
      }
      const payload = buildDraftPayload(currentForm, stepRef.current, country?.code,
        { publishKey: publishKeyRef.current, aiReview: aiReviewRef.current, wizardStep: wizardRef.current });
      const serialized = JSON.stringify(payload);
      if (!opts.force && serialized === lastSavedRef.current && meta?.id) return meta;
      setDraftStatus("saving");
      try {
        let saved;
        if (!meta?.id) {
          const { data } = await api.post("/users/me/listing-drafts", {
            kind: editId ? "edit" : "create",
            listing_id: editId || null,
            client_draft_id: clientDraftId,
            country_code: country?.code,
            payload,
          });
          saved = data;
          // Idempotent create may return an older copy; push current state.
          if (JSON.stringify(buildDraftPayload(formFromDraft(saved, blankForm()), stepRef.current, country?.code)) !== serialized) {
            const { data: updated } = await api.put(`/users/me/listing-drafts/${encId(saved.id)}`, {
              payload, base_version: saved.version, country_code: country?.code,
            });
            saved = updated;
          }
          saved = { ...saved, client_draft_id: clientDraftId };
        } else {
          const { data } = await api.put(`/users/me/listing-drafts/${encId(meta.id)}`, {
            payload, base_version: meta.version, force: Boolean(opts.force),
            country_code: country?.code,
          });
          saved = data;
        }
        const nextMeta = { id: saved.id, version: saved.version || (meta?.version || 0) + 1,
          kind: saved.kind || (editId ? "edit" : "create"),
          clientDraftId: saved.client_draft_id || meta?.clientDraftId || null };
        setDraftMeta(nextMeta); draftMetaRef.current = nextMeta;
        lastSavedRef.current = serialized;
        draftDirtyRef.current = false;
        setDraftStatus("saved");
        setConflictDraft(null);
        funnel("draft_saved", currentForm.category);
        loadDrafts();
        return nextMeta;
      } catch (e) {
        const serverDraft = detailRecOf(e).draft;
        if (statusOf(e) === 409 && serverDraft) {
          setConflictDraft(serverDraft);
          setDraftStatus("conflict");
        } else {
          setDraftStatus("local");
          const status = statusOf(e);
          if (!status || status >= 500 || status === 408 || status === 429) {
            enqueueSyncTask({
              kind: "draft_save",
              lane: `draft:${localKey || "create"}`,
              payload: {
                draft_id: meta?.id || null,
                client_draft_id: clientDraftId,
                base_version: meta?.version || null,
                kind: editId ? "edit" : "create",
                listing_id: editId || null,
                country_code: country?.code || null,
                draft_payload: payload,
                local_draft_key: localKey,
              },
            }).catch(() => {});
          }
          if (opts.throwOnError) throw e;
        }
        return null;
      }
    };
    saveChainRef.current = saveChainRef.current.then(run, run);
    return saveChainRef.current;
  };

  // Local snapshot immediately; server autosave debounced 5s
  // (was 800ms: a PUT per typing pause). Step change, app
  // background and unmount flush immediately; the payload hash
  // skip (lastSavedRef) makes every redundant flush free.
  useEffect(() => {
    if (!hydrated || !localKey || suppressAutosaveRef.current) return;
    const tid = setTimeout(() => {
      AsyncStorage.setItem(localKey, JSON.stringify({
        form: snapshotForm(form), step, wizardStep, wizardSteps: 6, meta: draftMetaRef.current, publishKey: publishKeyRef.current,
        aiReview: aiReviewRef.current,
      })).catch(() => setDraftStatus("local"));
    }, 250);
    return () => clearTimeout(tid);
  }, [form, step, wizardStep, hydrated, localKey]);
  persistDraftRef.current = persistDraft;
  useEffect(() => {
    if (!hydrated || suppressAutosaveRef.current || conflictDraft) return;
    if (!draftMetaRef.current?.id && !isMeaningfulDraft(form)) return;
    draftDirtyRef.current = true;
    const tid = setTimeout(() => { persistDraft(); }, 5000);
    return () => clearTimeout(tid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, step, wizardStep, hydrated, conflictDraft]);
  const prevDraftStepRef = useRef(null);
  useEffect(() => {
    const prev = prevDraftStepRef.current;
    prevDraftStepRef.current = `${step}:${wizardStep}`;
    if (prev === null || prev === `${step}:${wizardStep}`) return;
    if (draftDirtyRef.current && !suppressAutosaveRef.current) {
      persistDraftRef.current?.();
    }
  }, [step, wizardStep]);
  useEffect(() => {
    const flush = () => {
      if (draftDirtyRef.current && !suppressAutosaveRef.current) {
        persistDraftRef.current?.();
      }
    };
    let sub = null;
    try {
      sub = AppState.addEventListener("change", (next) => {
        if (next === "background" || next === "inactive") flush();
      });
    } catch (_) {}
    return () => {
      try { sub?.remove?.(); } catch (_) {}
      flush(); // unmount: never strand the last edits
    };
  }, []);

  const discardDraft = async (draft) => {
    const id = draft?.id || draftMetaRef.current?.id;
    try { if (id) await api.delete(`/users/me/listing-drafts/${encId(id)}`); } catch (_) {}
    if (!draft || id === draftMetaRef.current?.id) {
      suppressAutosaveRef.current = true;
      setDraftMeta(null); draftMetaRef.current = null;
      setConflictDraft(null); setDraftStatus("idle");
      publishKeyRef.current = null; lastSavedRef.current = "";
      setAiReview(null); resetErrorGate();
      if (localKey) AsyncStorage.removeItem(localKey).catch(() => {});
      if (!editId) { setForm(blankForm()); }
      else if (listingFormRef.current) { setForm(listingFormRef.current); }
      setTimeout(() => { suppressAutosaveRef.current = false; }, 0);
    }
    loadDrafts();
  };

  const cat = useMemo(() => categories.find(c => c.key === form.category), [categories, form.category]);
  if (!user) {
    return <View style={s.guestWrap} testID="post-guest">
                <Text style={s.guestTitle}>{t("سجّل دخولك للنشر")}</Text>
                <TouchableOpacity onPress={() => { const pending = createPendingAction("publish", {}); if (pending) AsyncStorage.setItem(PENDING_ACTION_KEY, JSON.stringify(pending)).catch(() => {}); goNav(navigation, "Login", { returnTo: "Post", returnParams: recOf(recOf(route).params) || {} }); }} style={s.guestBtn} testID="post-guest-login-btn" accessibilityRole="button">
                    <Text style={s.guestBtnText}>{t("تسجيل الدخول")}</Text>
                </TouchableOpacity>
            </View>;
  }

  // Phase 2: explicit choice between Camera and Gallery via ActionSheet.
  // We no longer try the camera silently first; the user picks.
  const _pickAIImageSource = () => new Promise((resolve) => {
    showFeedback(
      t("التعبئة بالذكاء الاصطناعي"),
      t("اختر مصدر الصورة"),
      [
        { text: t("التقاط صورة بالكاميرا"), onPress: () => resolve("camera") },
        { text: t("اختيار من المعرض"), onPress: () => resolve("gallery") },
        { text: t("إلغاء"), style: "cancel", onPress: () => resolve(null) },
      ],
      { cancelable: true, onDismiss: () => resolve(null) }
    );
  });

  const _captureForAI = async () => {
    const source = await _pickAIImageSource();
    if (!source) return null;
    if (source === "camera") {
      const camPerm = await ImagePicker.requestCameraPermissionsAsync();
      if (!camPerm.granted) {
        showFeedback(t("إذن الكاميرا"), t("الرجاء السماح بالوصول للكاميرا من الإعدادات"));
        return null;
      }
      const res = await ImagePicker.launchCameraAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        quality: 0.8,
        allowsEditing: false,
      });
      if (res.canceled || !res.assets?.[0]?.uri) return null;
      return res.assets[0];
    }
    // gallery
    const libPerm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!libPerm.granted) {
      showFeedback(t("إذن"), t("نحتاج صلاحية الصور"));
      return null;
    }
    const res2 = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality: 0.8,
    });
    if (res2.canceled || !res2.assets?.[0]?.uri) return null;
    return res2.assets[0];
  };

  const aiManualNotice = (data) => {
    const reason = data && typeof data === "object" ? data.reason : "";
    return reason === "quota_exceeded"
      ? t("انتهت حصة الذكاء الاصطناعي اليوم — أكمل النشر يدويًا مجانًا")
      : t("الذكاء الاصطناعي غير متاح حاليًا — أكمل النشر يدويًا مجانًا");
  };
  // U-038: server face/plate heuristic stops the send (422) before
  // any provider call. Warn with counts; resend the SAME payload
  // (same idempotency key; gate precedes the quota ledger) only on
  // explicit ack. Decline/dismiss rethrows into the manual
  // fallback -- photo stays attached, posting stays free.
  const postAutofillWithPrivacyAck = async (payload) => {
    try {
      return await api.post("/ai/listing-autofill", payload);
    } catch (e) {
      const regions = privacyRegionsOf(e);
      if (!regions) throw e;
      const ok = await new Promise((resolve) => {
        showFeedback(
          t("التعبئة بالذكاء الاصطناعي"),
          `${t("قد تحتوي الصورة على وجه أو لوحة سيارة. إن أرسلتها للتحليل فقد تصل هذه المناطق إلى مزود الذكاء الاصطناعي الخارجي. يمكنك طمسها أو قصها أولًا، أو الإكمال يدويًا مجانًا دون إرسال.")} (${t("وجوه محتملة")}: ${regions.faces}، ${t("لوحات محتملة")}: ${regions.plates})`,
          [
            { text: t("أفهم، أكمل"), onPress: () => resolve(true) },
            { text: t("إلغاء"), style: "cancel",
              onPress: () => resolve(false) },
          ],
          { cancelable: true, onDismiss: () => resolve(false) }
        );
      });
      if (!ok) throw e;
      return api.post("/ai/listing-autofill",
        { ...payload, privacy_ack: true });
    }
  };
  const aiAutofill = async () => {
    try {
      const asset = await _captureForAI();
      if (!asset) return;
      setAiBusy(true);
      // S16 unified contract: re-encoded EXIF-stripped <=1600px
      // copy only; the picker original/base64 is never sent.
      const ai = await aiImageAsset(asset);
      if (!ai.ok || !ai.imageBase64) {
        showFeedback(t("التعبئة بالذكاء الاصطناعي"),
          t("تعذر تجهيز الصورة على هذا الجهاز — يمكنك الإكمال يدويًا مجانًا"));
        if (asset.uri) uploadAssets([asset]);
        setTimeout(() => scrollToSection("media"), 350);
        return;
      }
      let data = null;
      try {
        ({ data } = await postAutofillWithPrivacyAck({
          image_base64: ai.imageBase64,
          image_quality: ai.quality || undefined,
          idempotency_key: makeClientId("ai"),
          lang: ["ar", "en", "ur", "hi", "bn", "fr"].includes(lang) ? lang : "ar",
          category_key: formRef.current?.category || undefined,
          subcategory_key: formRef.current?.subcategory || undefined,
        }));
      } catch (e) {
        if (asset.uri) uploadAssets([asset]);
        setTimeout(() => scrollToSection("media"), 350);
        showFeedback(t("التعبئة بالذكاء الاصطناعي"),
          aiManualNotice(e && e.response && e.response.data));
        return;
      }
      if (asset.uri) uploadAssets([asset]);
      setTimeout(() => scrollToSection("media"), 350);
      if (!data || data.configured !== true) {
        showFeedback(t("التعبئة بالذكاء الاصطناعي"), aiManualNotice(data));
        return;
      }
      const warnings = data.image_quality && Array.isArray(data.image_quality.warnings)
        ? data.image_quality.warnings : [];
      if (warnings.length) {
        showFeedback(t("جودة الصورة"),
          t("الصورة ضبابية أو مظلمة — جرّب صورة أوضح"));
      }
      setAiReview(data);
    } catch (e) {
      showFeedback(t("خطأ"), formatApiError(e) || t("تعذر التعبئة"));
    } finally {
      setAiBusy(false);
    }
  };
  // AI from video (item 16): extract still frames with expo-video's
  // thumbnail generator (existing lib), feed the middle frame to the
  // same autofill contract as web; the video itself stays attached.
  // Guarded: builds without thumbnail support attach the video and say
  // so instead of failing the journey.
  const aiAutofillVideo = async () => {
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) { showFeedback(t("إذن"), t("نحتاج صلاحية الوسائط")); return; }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Videos, quality: 0.8,
      });
      if (result.canceled || !result.assets?.[0]) return;
      const asset = result.assets[0];
      setAiBusy(true);
      uploadVideoAsset(asset);
      // One representative frame, through the same S16 image
      // contract as photos: re-encoded <=1600px, EXIF-free,
      // <=2MiB, with on-device quality/dHash. One provider call.
      let frame = null;
      try {
        const { createVideoPlayer } = require("expo-video");
        const player = createVideoPlayer(asset.uri);
        const thumbs = await player.generateThumbnailsAsync([2]);
        const thumb = (thumbs || [])[0];
        if (thumb?.uri) {
          frame = await aiImageAsset({
            uri: thumb.uri,
            width: thumb.width || asset.width,
            height: thumb.height || asset.height,
          });
        }
        if (player.release) player.release();
      } catch (_) { frame = null; }
      if (!frame || !frame.base64) {
        showFeedback(t("التعبئة بالذكاء الاصطناعي"),
          t("تعذر استخراج إطارات من الفيديو على هذا الجهاز — أُرفق الفيديو ويمكنك الإكمال يدويًا"));
        setTimeout(() => scrollToSection("media"), 350);
        return;
      }
      let data = null;
      try {
        ({ data } = await postAutofillWithPrivacyAck({
          image_base64: frame.base64,
          image_quality: frame.quality || undefined,
          idempotency_key: makeClientId("ai"),
          lang: ["ar", "en", "ur", "hi", "bn", "fr"].includes(lang) ? lang : "ar",
          category_key: formRef.current?.category || undefined,
          subcategory_key: formRef.current?.subcategory || undefined,
        }));
      } catch (e) {
        setTimeout(() => scrollToSection("media"), 350);
        showFeedback(t("التعبئة بالذكاء الاصطناعي"),
          aiManualNotice(e && e.response && e.response.data));
        return;
      }
      setTimeout(() => scrollToSection("media"), 350);
      if (!data || data.configured !== true) {
        showFeedback(t("التعبئة بالذكاء الاصطناعي"), aiManualNotice(data));
        return;
      }
      setAiReview(data);
    } catch (e) {
      showFeedback(t("خطأ"), formatApiError(e) || t("تعذر التعبئة"));
    } finally {
      setAiBusy(false);
    }
  };
  // Per-file upload jobs: progress state per file, retry from its row,
  // caps enforced before upload (30 images / 5 videos, server contract).
  const runMediaJob = async (job) => {
    setMediaJobs(js => js.map(j => j.id === job.id ? { ...j, status: "uploading", error: "" } : j));
    let queuedUri = null;
    let queuedMime = null;
    try {
      const isVideo = job.kind === "video";
      const ext = (job.asset.uri.split(".").pop() || (isVideo ? "mp4" : "jpg")).toLowerCase();
      // S17 EXIF fail-closed: listing photos are re-encoded on
      // device (1600px WebP, EXIF/GPS stripped). If the native
      // manipulator is absent or the re-encode fails, the upload
      // is BLOCKED -- the original picker asset (EXIF/GPS intact,
      // possibly HEIC mislabelled as JPEG) never leaves the phone.
      let uploadUri = job.asset.uri;
      if (isVideo) { queuedUri = uploadUri; queuedMime = "video/mp4"; }
      let isWebp = false;
      let thumbUri = null;
      let width = job.asset.width || null;
      let height = job.asset.height || null;
      let thumbWidth = null;
      let thumbHeight = null;
      if (!isVideo) {
        const resized = await resizeImageAsset(job.asset);
        if (!resized.ok || !resized.main?.uri) {
          throw new Error("image_reencode_unavailable");
        }
        uploadUri = resized.main.uri;
        queuedUri = uploadUri; queuedMime = "image/webp";
        isWebp = true;
        width = resized.main.width || width;
        height = resized.main.height || height;
        if (resized.thumb?.uri) {
          thumbUri = resized.thumb.uri;
          thumbWidth = resized.thumb.width || null;
          thumbHeight = resized.thumb.height || null;
        }
      }
      // Signed direct-to-R2 upload (intent -> presigned PUT ->
      // complete); the Workers API refuses multipart bytes.
      let dhash = null;
      if (!isVideo) {
        try {
          const ai = await aiImageAsset(job.asset);
          dhash = ai && ai.quality ? ai.quality.dhash : null;
        } catch (_) { dhash = null; }
      }
      const out = await uploadSignedUri({
        api, uri: uploadUri, dhash,
        kind: isVideo ? "video" : "image", scope: "listing",
        mimeType: isVideo
          ? (ext === "mov" ? "video/quicktime"
            : ext === "webm" ? "video/webm" : "video/mp4")
          : (isWebp ? "image/webp" : "image/jpeg"),
        thumbUri, thumbMimeType: "image/webp",
        width, height, thumbWidth, thumbHeight,
        durationMs: isVideo && job.asset.duration
          ? Math.round(job.asset.duration) : null,
      });
      if (!out.url) throw new Error("upload_failed");
      funnel("posting_media_added");
      setForm(f => isVideo
        ? { ...f, videos: [...(f.videos || []), out.url].slice(0, 5) }
        : { ...f, images: [...f.images, out.url].slice(0, 30) });
      setMediaJobs(js => js.filter(j => j.id !== job.id));
    } catch (e) {
      const reencode = e && e.message === "image_reencode_unavailable";
      // S21: queue the (EXIF-stripped) file durably; over the blob
      // cap it stays a visible failed job instead of rotting silently.
      if (!reencode && queuedUri) {
        try {
          const blobId = makeIdempotencyKey("blob");
          const stored = await putMediaBlobFromUri(blobId, queuedUri, { type: queuedMime });
          if (stored.ok) {
            await enqueueSyncTask({
              kind: "media_upload",
              lane: `draft:${localKey || "create"}`,
              blob_ref: blobId,
              payload: { kind: job.kind === "video" ? "video" : "image", scope: "listing", mime_type: queuedMime, local_draft_key: localKey },
            });
          }
        } catch (_) {}
      }
      if (reencode) {
        showFeedback(t("خطأ"), t("تعذرت معالجة الصورة على الجهاز لحذف بيانات الموقع منها، فتم إيقاف الرفع حمايةً لخصوصيتك. حدّث التطبيق وحاول مجدداً."));
      }
      setMediaJobs(js => js.map(j => j.id === job.id ? { ...j, status: "failed", error: reencode ? "image_reencode_unavailable" : "upload_failed" } : j));
    }
  };
  const queueMedia = (assets, kind) => {
    // Client caps before upload (mediaCompression mirror of web):
    // image <=15MB, video <=60MB/60s. Images then resize to 1600px
    // WebP in runMediaJob via expo-image-manipulator (issue 397).
    const valid = (assets || []).filter(asset => {
      const check = validateAsset(asset, kind);
      if (!check.ok) {
        showFeedback(t("خطأ"), kind === "video"
          ? t("الفيديو أكبر من 60 ميجابايت أو أطول من 60 ثانية")
          : t("الصورة أكبر من 15 ميجابايت"));
      }
      return check.ok;
    });
    assets = valid;
    const current = kind === "video" ? (formRef.current?.videos || []).length : (formRef.current?.images || []).length;
    const cap = kind === "video" ? 5 : 30;
    const room = Math.max(0, cap - current);
    const accepted = (assets || []).slice(0, room);
    if ((assets || []).length > room) {
      showFeedback(t("خطأ"), kind === "video" ? t("الحد الأقصى 5 فيديوهات") : t("الحد الأقصى 30 صورة"));
    }
    const jobs = accepted.map(asset => ({ id: makeClientId("media"), kind, asset, status: "queued", error: "" }));
    if (!jobs.length) return;
    setMediaJobs(js => [...js, ...jobs]);
    jobs.forEach(job => { runMediaJob(job); });
  };
  const uploadAssets = async assets => queueMedia(assets, "image");
  const pickImage = async () => {
    try {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      showFeedback(t("إذن"), t("نحتاج صلاحية الصور"));
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality: 0.8,
      allowsMultipleSelection: true
    });
    if (!result.canceled) await uploadAssets(result.assets);
    } catch (_) {}
  };
  const takePhoto = async () => {
    try {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      showFeedback(t("إذن"), t("نحتاج صلاحية الكاميرا"));
      return;
    }
    // Owner directive: camera should also allow VIDEO capture (not just
    // photos). Present an action sheet to choose photo vs. video.
    showFeedback(t("الكاميرا"), t("ماذا تريد التقاطه؟"), [
      {
        text: t("صورة"),
        onPress: async () => {
          try {
          const result = await ImagePicker.launchCameraAsync({
            mediaTypes: ImagePicker.MediaTypeOptions.Images,
            quality: 0.8,
          });
          if (!result.canceled) await uploadAssets(result.assets);
          } catch (_) {}
        },
      },
      {
        text: t("فيديو"),
        onPress: async () => {
          try {
          const result = await ImagePicker.launchCameraAsync({
            mediaTypes: ImagePicker.MediaTypeOptions.Videos,
            quality: 0.8,
            videoMaxDuration: 60,
          });
          if (!result.canceled && result.assets?.[0]) await uploadVideoAsset(result.assets[0]);
          } catch (_) {}
        },
      },
      { text: t("إلغاء"), style: "cancel" },
    ]);
    } catch (_) {}
  };
  const pickModel3D = async () => {
    try {
    const result = await DocumentPicker.getDocumentAsync({ type: ["model/gltf-binary", "application/octet-stream"], copyToCacheDirectory: true });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    if (!/\.glb$/i.test(asset.name || "")) { showFeedback(t("خطأ"), t("يرجى اختيار ملف GLB للعرض الأصلي")); return; }
    if (asset.size && asset.size > 80 * 1024 * 1024) { showFeedback(t("خطأ"), t("ملف 3D أكبر من 80 ميجابايت")); return; }
    setUploadingModel(true);
    try {
      const out = await uploadSignedUri({
        api, uri: asset.uri, kind: "document", scope: "listing",
        mimeType: "model/gltf-binary",
      });
      if (!out.url) throw new Error("upload_failed");
      setForm(f => ({ ...f, custom_fields: { ...f.custom_fields, model_3d_url: out.url } }));
    } catch (_) { showFeedback(t("خطأ"), t("فشل رفع نموذج 3D")); }
    finally { setUploadingModel(false); }
    } catch (_) {}
  };
  const pickVideo = async () => {
    try {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      showFeedback(t("إذن"), t("نحتاج صلاحية الوسائط"));
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Videos,
      quality: 0.8,
      videoMaxDuration: 60
    });
    if (result.canceled || !result.assets?.[0]) return;
    await uploadVideoAsset(result.assets[0]);
    } catch (_) {}
  };
  // Shared video uploader so both `pickVideo` (gallery) and `takePhoto`
  // (camera-video branch) push via the unified media upload.
  const uploadVideoAsset = async (asset) => queueMedia([asset], "video");
  const removeVideo = idx => setForm(f => ({
    ...f,
    videos: (f.videos || []).filter((_, k) => k !== idx),
    video_captions: (f.video_captions || []).filter((_, k) => k !== idx)
  }));
  const useMyLocation = async () => {
    try {
    const perm = await Location.requestForegroundPermissionsAsync();
    if (!perm.granted) {
      showFeedback(t("إذن"), t("نحتاج صلاحية الموقع"));
      return;
    }
      const loc = await Location.getCurrentPositionAsync({});
      const lat = loc.coords.latitude;
      const lng = loc.coords.longitude;
      // Primary: hit the new Geonames-backed /locations/locate which returns
      // the FULL cascading path (adm1/adm2/adm3/city). Auto-falls back to EG
      // server-side if the user's country has no data yet.
      try {
        const { data } = await api.get("/locations/locate", { params: { lat, lng, country: country?.code || "SA", lang } });
        const sel = data?.selection || {};
        const leaf = sel.city || sel.adm3 || sel.adm2 || sel.adm1;
        const ids = selectionIds(sel);
        setForm(f => ({
          ...f,
          lat, lng,
          location: sel,
          city: ids.city,
          district: ids.district,
          region_id: ids.region_id,
          city_id: ids.city_id,
          district_id: ids.district_id,
          location_id: ids.location_id,
        }));
        showFeedback(`${t("تم اقتراح:")} ${leaf?.name || ""}\n${t("يمكنك تغييرها يدوياً.")}`);
        return;
      } catch (_) { /* fall through to legacy /geo/reverse */ }
      // Legacy fallback (older /geo/reverse — kept for safety).
      try {
        const { data } = await api.get("/geo/reverse", { params: { lat, lng, lang: "ar" } });
        if (data?.out_of_area) {
          setForm(f => ({ ...f, lat, lng }));
          showFeedback(t("موقعك خارج المنطقة المدعومة. اختر المدينة يدوياً."));
        } else if (data?.city) {
          setForm(f => ({ ...f, lat, lng, city: data.city, district: data.district || "", location: {}, region_id: null, city_id: null, district_id: null, location_id: null }));
          resolveLegacySelection({ country: country?.code || "SA", lang, city: data.city, district: data.district })
            .then(sel => {
              if (Object.keys(sel).length) {
                const ids = selectionIds(sel);
                setForm(f => ({ ...f, location: sel, city: ids.city, district: ids.district, region_id: ids.region_id, city_id: ids.city_id, district_id: ids.district_id, location_id: ids.location_id }));
              }
            })
            .catch(() => {});
          showFeedback(`${t("تم اقتراح:")} ${data.city}${data.district ? " — " + data.district : ""}\n${t("يمكنك تغييرها يدوياً.")}`);
        } else {
          setForm(f => ({ ...f, lat, lng }));
          showFeedback(t("تم تحديد موقعك. اختر المدينة يدوياً."));
        }
      } catch (_) {
        setForm(f => ({ ...f, lat, lng }));
        showFeedback(t("تم تحديد موقعك"));
      }
    } catch (_) {
      showFeedback(t("خطأ"), t("تعذّر الوصول للموقع"));
    }
  };
  // Required-field validation is taxonomy-driven (Phase 1): the same
  // /meta/categories field metadata that renders the form decides what is
  // required for the chosen subcategory. Auctions stay exempt (auction
  // submission shape is owned server-side), matching backend policy.
  // Inline validation: every error keyed to its field/section, first
  // error scrolled into focus on publish (design §10).
  const collectErrors = () => {
    const errors = {};
    const cf = form.custom_fields || {};
    const mode = priceModeOf(form);
    const isStory = form.format === "story" || cf.is_story || form.subcategory === "story";
    const isAuction = form.format === "auction" || cf.is_auction
      || form.category === "auctions";
    if (!form.category) errors.category = t("اختر التصنيف");
    if ((form.category === "jobs" || form.category === "services") && !cf.post_type) {
      errors.intent = t("اختر نية النشر أولًا");
    } else if (cat?.subcategories?.length
        && !form.subcategory && !isStory) {
      errors.subcategory = t("اختر التصنيف الفرعي");
    }
    if ((form.title || "").trim().length < 4) errors.title = t("العنوان قصير جدًا (4 أحرف على الأقل)");
    if ((form.title || "").length > 120) errors.title = t("العنوان طويل جدًا (120 حرفًا كحد أقصى)");
    if ((form.description || "").length > 4000) errors.description = t("الوصف طويل جدًا (4000 حرف كحد أقصى)");
    if (!form.city_id && !form.city) errors.location = t("الرجاء اختيار المدينة");
    if (isStory && !(form.videos || []).length) errors.video = t("الستوري يتطلب رفع فيديو قصير");
    if ((form.video_captions || []).some((c) => typeof c === "string" && c.trim() && !sanitizeCaptionUrl(c))) {
      errors.video = t("رابط الترجمة غير صالح: يجب أن يكون رابط https أو مسارًا داخليًا ينتهي بـ .vtt");
    }
    if (isAuction) {
      if (!(Number(form.price) > 0)) errors.price = t("أدخل سعر البداية");
      const start = Number(form.price) || 0;
      const inc = Number(cf.min_increment);
      if (cf.min_increment && !(inc > 0)) {
        errors.cf_min_increment = t("أقل زيادة يجب أن تكون أكبر من صفر");
      }
      const buyNow = Number(cf.buy_now_price);
      if (buyNow && start && buyNow <= start) {
        errors.cf_buy_now_price = t("سعر «اشتر الآن» يجب أن يكون أعلى من سعر البداية");
      }
      const reserve = Number(cf.reserve_price);
      if (reserve && start && reserve < start) {
        errors.cf_reserve_price = t("السعر الاحتياطي لا يقل عن سعر البداية");
      }
      if (cf.auction_duration === "custom_date") {
        const end = cf.end_date ? new Date(String(cf.end_date).replace(" ", "T")) : null;
        if (!end || Number.isNaN(end.getTime()) || end.getTime() <= Date.now()) {
          errors.cf_end_date = t("اختر تاريخ انتهاء في المستقبل");
        }
      }
    } else if (form.category === "jobs") {
      const min = Number(cf.salary_min);
      const max = Number(cf.salary_max);
      if ((cf.salary_min && !(min > 0)) || (cf.salary_max && !(max > 0))) {
        errors.cf_salary_min = t("أدخل راتبًا صحيحًا أكبر من صفر");
      } else if (min > 0 && max > 0 && max < min) {
        errors.cf_salary_max = t("الحد الأعلى للراتب لا يقل عن الحد الأدنى");
      }
    } else if (form.category === "services") {
      if (mode !== "negotiable" && mode !== "on_request" && !(Number(cf.rate) > 0)) {
        errors.cf_rate = t("أدخل الأجر أو اختر قابل للتفاوض");
      }
    } else if (form.category && ["fixed", "negotiable"].includes(mode)
        && !(Number(form.price) > 0)) {
      errors.price = t("أدخل السعر أو اختر عند التواصل");
    }
    // Per-field taxonomy errors; edit exempt only for unchanged fields
    // (quality warning instead, item 20 — web parity).
    const warnings = [];
    if (form.category && form.category !== "auctions" && !isStory) {
      const missing = missingRequiredFields(cat, form.subcategory, cf,
        ["post_type", "negotiable", "min_increment", "starting_bid", "end_date"]);
      for (const f of missing) {
        const unchanged = editId && originalCfRef.current
          && String(originalCfRef.current[f.key] ?? "") === String(cf[f.key] ?? "");
        if (unchanged) warnings.push(f.label || f.label_ar || f.key);
        else errors[`cf_${f.key}`] = `${t("حقل مطلوب:")} ${f.label || f.label_ar || f.key}`;
      }
    }
    setQualityWarnings(warnings);
    if (form.show_phone && form.phone_source === "account" && !user?.phone_verified) {
      errors.contact = t("وثّق رقم هاتفك أولاً أو اختر رقمًا مخصصًا للإعلان");
    }
    if (form.show_phone && form.phone_source === "custom") {
      const digits = String(form.custom_phone || "").replace(/\D/g, "");
      if (digits.length < 6) errors.contact = t("الرجاء إدخال رقم جوال صالح للإعلان");
    }
    // Batch 4: mandatory defect declaration; legacy edits are
    // grandfathered for unrelated changes (backend 422 mirror).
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
    if (declErr) errors.disclosure = t(declErr);
    return errors;
  };
  const scrollToSection = (key) => {
    const y = sectionY.current[key];
    if (typeof y === "number") scrollRef.current?.scrollTo({ y: Math.max(0, y - 12), animated: !reducedMotion });
  };
  // Auto-advance after a decisive choice: wait for the revealed
  // section to lay out, then bring it into view; retry once in
  // case its anchor registered late (details mount on choice).
  const scrollAdvance = (key, delay = 320) => {
    if (!key) return;
    setTimeout(() => scrollToSection(key), delay);
    setTimeout(() => scrollToSection(key), delay + 300);
  };
  const advanceToSection = (key) => scrollAdvance(key, 120);
  const onFieldBlur = (key) => {
    setTouchedFields(prev => (prev.includes(key) ? prev : [...prev, key]));
    setFieldErrors(collectErrors());
  };
  collectErrorsRef.current = collectErrors;
  const focusFirstError = (errors) => {
    const order = ["category", "intent", "subcategory", "title", "price",
      "location", "description", "disclosure", "contact", "video"];
    const cfFirst = Object.keys(errors).find(k => k.startsWith("cf_"));
    // Identity specs (cf_*) come before the title in design order.
    const first = ["category", "intent", "subcategory"].find(k => errors[k])
      || cfFirst || order.find(k => errors[k]);
    if (!first) return;
    const cfDef = first.startsWith("cf_")
      ? (cat?.fields || []).find(f => f.key === first.slice(3)) : null;
    setWizardStep({ video: 0, category: 1, intent: 1, subcategory: 1,
      price: 3, location: 3, title: 4, description: 4,
      disclosure: 4, contact: 5 }[first]
      ?? (cfDef ? { identity: 2, specs: 2, price: 3 }[
          stepPartForField(cfDef)] ?? 2 : 2));
    if (first === "category") { scrollToSection("category"); return; }
    if (first === "intent" || first === "subcategory") { scrollToSection(first); return; }
    scrollToSection(first.startsWith("cf_") ? "taxonomy"
      : first === "video" ? "media" : first);
    if (first === "title") setTimeout(() => titleRef.current?.focus(), 350);
    if (first === "description") setTimeout(() => descRef.current?.focus(), 350);
  };
  const previewDiscovery = async () => {
    setDiscoveryBusy(true);
    setErr("");
    try {
      const { data } = await api.post("/listings/discovery-preview", {
        title: form.title,
        description: form.description,
        price: form.price ? Number(form.price) : null,
        category: form.category,
        city: form.city,
        district: form.district,
        custom_fields: form.custom_fields || {},
        images: form.images || [],
        post_type: form.custom_fields?.post_type || form.post_type || "offer",
      });
      setDiscovery(data || null);
    } catch (e) {
      setErr(formatApiError(e) || t("تعذر تقييم اكتمال الإعلان"));
    } finally {
      setDiscoveryBusy(false);
    }
  };

  const submit = async () => {
    if (busy || !tapGuard("post-submit")) return; // double-tap guard
    setErr("");
    setPublishAttempted(true);
    const errors = collectErrors();
    setFieldErrors(errors);
    if (Object.keys(errors).length) {
      hapticError();
      // Field errors render once, at their field; the sticky bar
      // never repeats the first one as a summary duplicate.
      setErr("");
      funnel("posting_validation_error");
      focusFirstError(errors);
      return;
    }
    funnel("posting_publish_attempt");
    if (conflictDraft) {
      setErr(t("تغيّرت المسودة من جهاز آخر — اختر النسخة التي تريدها أولًا"));
      return;
    }
    setBusy(true);
    // Mint the publish key and freeze the publish-time extras
    // BEFORE persistDraft: the draft payload (ai_state.publish_key)
    // and an offline-queued publish for a brand-new draft must
    // carry the exact same key/auction/VIN/IMEI as the online
    // attempt — generating the key after the save left a failed
    // first save with no key and nothing queueable.
    if (!publishKeyRef.current) publishKeyRef.current = makeClientId("publish");
    const idKind = identifierKindFor(form.category);
    const idValue = identifierValue.trim();
    const auctionPayload = auctionPublishPayload(form);
    const identifierPayload = idKind && idValue ? { [idKind]: idValue }
      : idKind && identifierClear ? { [idKind]: null } : {};
    try {
      if (localKey) await AsyncStorage.setItem(localKey, JSON.stringify({
        form: snapshotForm(formRef.current), step: stepRef.current,
        meta: draftMetaRef.current, publishKey: publishKeyRef.current,
        aiReview: aiReviewRef.current,
      })).catch(() => {});
      // Publish through the draft endpoint (idempotent): save latest
      // state first, then publish with a stable key so a network retry
      // returns the same listing instead of duplicating it.
      const meta = await persistDraft({ createEvenIfEmpty: true, throwOnError: true });
      const draftId = meta?.id || draftMetaRef.current?.id;
      if (!draftId) throw new Error(t("تعذر حفظ المسودة قبل النشر"));
      if (localKey) await AsyncStorage.setItem(localKey, JSON.stringify({
        form: snapshotForm(formRef.current), step: stepRef.current,
        meta: draftMetaRef.current, publishKey: publishKeyRef.current,
        aiReview: aiReviewRef.current,
      })).catch(() => {});
      const { data } = await api.post(`/users/me/listing-drafts/${encId(draftId)}/publish`, {
        idempotency_key: publishKeyRef.current,
        ...(auctionPayload ? { auction: auctionPayload } : {}),
        ...(form.defects_declaration
          ? { defects_declaration: form.defects_declaration } : {}),
        // Publish-time only; explicit null clears on edit.
        ...identifierPayload,
      });
      const listingId = data?.listing_id || data?.listing?.id;
      // Remember last category/contact as visible shortcuts/defaults.
      if (lastCatKey) AsyncStorage.setItem(lastCatKey, JSON.stringify({
        category: form.category, subcategory: form.subcategory,
        post_type: form.custom_fields?.post_type || null, format: form.format || null,
      })).catch(() => {});
      if (lastContactKey) AsyncStorage.setItem(lastContactKey, JSON.stringify({
        show_phone: form.show_phone, phone_source: form.phone_source,
        custom_phone: form.custom_phone, custom_phone_country: form.custom_phone_country,
      })).catch(() => {});
      if (localKey) AsyncStorage.removeItem(localKey).catch(() => {});
      publishKeyRef.current = null;
      hapticSuccess();
      navigation.replace("ListingDetail", { id: listingId });
      maybeRequestRatingAfterSuccess();
    } catch (e) {
      const status = statusOf(e);
      let queuedPublish = false;
      if ((!status || status >= 500 || status === 408 || status === 429)
        && publishKeyRef.current) {
        const r = await enqueueSyncTask({
          kind: "publish",
          lane: `draft:${localKey || "create"}`,
          idempotency_key: publishKeyRef.current,
          payload: {
            draft_id: draftMetaRef.current?.id || null,
            local_draft_key: localKey,
            defects_declaration: form.defects_declaration || null,
            // Same frozen extras as the online attempt: auction
            // terms and VIN/IMEI (or explicit clear) must survive
            // the offline queue, not silently drop.
            ...(auctionPayload ? { auction: auctionPayload } : {}),
            ...identifierPayload,
          },
        }).catch(() => null);
        queuedPublish = Boolean(r && r.ok);
      }
      setErr(queuedPublish
        ? t("حُفظ على الجهاز وسيُرسل عند عودة الاتصال")
        : (formatApiError(e) || e?.message || t("تعذر النشر")));
      setDraftStatus(draftMetaRef.current?.id ? "saved" : "local");
    } finally {
      setBusy(false);
    }
  };

  const missingTaxonomy = (form.category && form.category !== "auctions" &&
    form.format !== "story" && !form.custom_fields?.is_story)
    ? missingRequiredField(cat, form.subcategory, form.custom_fields || {}, ["post_type", "negotiable"])
    : null;
  const readiness = readinessItems(form, cat, missingTaxonomy);
  const readinessDone = readiness.filter(i => i.done && !i.optional).length;
  const readinessTotal = readiness.filter(i => !i.optional).length;
  const readinessLabels = {
    category: t("التصنيف"), subcategory: t("التصنيف الفرعي"),
    title: t("العنوان"), description: t("الوصف"), location: t("الموقع"),
    taxonomy: t("المواصفات المطلوبة"), video: t("فيديو الستوري"),
    price: t("السعر"), media: t("الصور والفيديو"),
    descriptive_title: t("عنوان وصفي"), contact: t("وسيلة التواصل"),
    disclosure: t("الإفصاح عن العيوب"),
  };
  // One screen, no step bar: the readiness checklist in the bottom
  // bar is the only progress surface, and tapping an item scrolls
  // to that section in the same scroll view.
  const readinessSection = {
    category: "category", subcategory: "category", title: "title",
    descriptive_title: "title", description: "description",
    location: "location", taxonomy: "taxonomy", video: "media",
    price: "price", media: "media", contact: "contact",
    disclosure: "disclosure",
  };
  const goToReadiness = (key) => {
    hapticSelection();
    setWizardStep({ media: 0, video: 0, category: 1, subcategory: 1,
      taxonomy: 2, price: 3, location: 3, title: 4,
      descriptive_title: 4, description: 4, disclosure: 4,
      contact: 5 }[key] ?? 2);
    scrollToSection(form.category || editId || (form.images || []).length
      ? (readinessSection[key] || "category") : "category");
  };
  const stepLabels = [t("الصور"), t("الفئة"), t("التفاصيل"),
    t("السعر والموقع"), t("العنوان والوصف"), t("التواصل والنشر")];
  // Classification must be complete (subcategory + intent) before
  // details: advancing with only a category showed the union of
  // every subcategory's fields (car asked boat/truck/rental).
  const classificationComplete = Boolean(form.category)
    && (Boolean(form.subcategory)
      || !(cat?.subcategories?.length)
      || form.format === "story" || form.custom_fields?.is_story)
    && (!["jobs", "services"].includes(form.category)
      || Boolean(form.custom_fields?.post_type));
  const wizardNext = () => {
    if (wizardStep === 1 && !classificationComplete) {
      // Was a silent no-op (web reopens the category grid): name
      // the missing decision instead of a dead button.
      showFeedback(t("أكمل اختيار الفئة أولًا"),
        !form.category ? t("اختر الفئة للمتابعة")
          : ["jobs", "services"].includes(form.category)
            && !form.custom_fields?.post_type
            ? t("اختر نوع الإعلان للمتابعة")
            : t("اختر الفئة الفرعية للمتابعة"));
      return;
    }
    setWizardStep(v => Math.min(5, v + 1));
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  };
  const wizardBack = () => {
    setWizardStep(v => Math.max(0, v - 1));
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  };
  const draftStatusText = {
    saving: t("جاري حفظ المسودة..."),
    saved: t("حُفظت المسودة"),
    local: t("حُفظت على الجهاز — ستُزامن عند عودة الاتصال"),
    conflict: t("تغيّرت المسودة من جهاز آخر"),
    error: t("تعذر حفظ المسودة"),
  }[draftStatus];
  const createDrafts = drafts.filter(d => d.kind !== "edit" && d.id !== draftMeta?.id);

  return <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{
    flex: 1,
    backgroundColor: palette.bg
  }}>
            <View style={[s.header, { paddingTop: Math.min(insets.top + 2, insets.top + 4) }]}>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("العودة")} testID="post-back" onPress={() => { try { if (navigation.canGoBack?.()) navigation.goBack(); else navigation.reset?.({ index: 0, routes: [{ name: "Main" }] }); } catch (_) {} }} style={s.headBtn} hitSlop={8}>
                    {I18nManager.isRTL ? <ChevronRight size={26} color={palette.text} /> : <ChevronLeft size={26} color={palette.text} />}
                </TouchableOpacity>
                <View style={{ flex: 1 }}>
                    <Text style={s.headTitle}>{editId ? t("تعديل الإعلان") : t("نشر الإعلان")}</Text>
                    {!!draftStatusText && draftStatus !== "idle" && <Text style={s.draftStatusText} testID="post-draft-status">{draftStatusText}</Text>}
                </View>
            </View>
            <View testID="post-progress" style={{ flexDirection: "row", gap: 4, paddingHorizontal: 16, paddingVertical: 8 }}>
                {POST_STEP_KEYS.map((key, i) => (
                  <TouchableOpacity key={key} testID={`post-step-${key}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: i === wizardStep }}
                    onPress={() => {
                      if (i <= wizardStep || classificationComplete) setWizardStep(i);
                      else showFeedback(t("أكمل اختيار الفئة أولًا"),
                        t("اختر الفئة للمتابعة"));
                    }}
                    style={{ flex: 1, minHeight: 44, justifyContent: "center" }}>
                    <View style={{ height: 5, borderRadius: 3,
                      backgroundColor: i <= wizardStep ? palette.primary : palette.border }} />
                    <Text numberOfLines={2} style={{ fontSize: 12, marginTop: 4, lineHeight: 15,
                      textAlign: "center", fontWeight: i === wizardStep ? "800" : "600",
                      color: i === wizardStep ? palette.text : palette.textMuted }}>
                      {`${i + 1}. ${stepLabels[i]}`}
                    </Text>
                  </TouchableOpacity>
                ))}
            </View>
            <ScrollView ref={scrollRef} contentContainerStyle={{
      padding: 16,
      paddingBottom: 190
    }} keyboardShouldPersistTaps="handled">
                {conflictDraft && <View style={s.conflictBox} testID="post-draft-conflict">
                    <Text style={s.conflictTitle}>{t("تغيّرت هذه المسودة من جهاز آخر")}</Text>
                    <Text style={s.conflictSub}>{t("اختر النسخة التي تريد الاحتفاظ بها؛ لن يُكتب فوق أي نسخة بصمت.")}</Text>
                    <View style={s.conflictRow}>
                        <TouchableOpacity style={s.conflictBtn} onPress={() => applyDraft(conflictDraft)} testID="post-conflict-server" accessibilityRole="button">
                            <Text style={s.conflictBtnText}>{t("استخدام نسخة الجهاز الآخر")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={s.conflictBtn} onPress={() => persistDraft({ force: true })} testID="post-conflict-mine" accessibilityRole="button">
                            <Text style={s.conflictBtnText}>{t("الاحتفاظ بنسختي")}</Text>
                        </TouchableOpacity>
                    </View>
                </View>}
                {wizardStep === 0 && <MediaSection
                    form={form} setForm={setForm} errors={shownErrors}
                    onSectionLayout={(key, y) => { sectionY.current[key] = y; }}
                    onPickImage={pickImage} onTakePhoto={takePhoto}
                    uploadingImg={mediaJobs.some(j => j.kind === "image" && j.status === "uploading")}
                    onPickVideo={pickVideo} onRemoveVideo={removeVideo}
                    uploadingVid={mediaJobs.some(j => j.kind === "video" && j.status === "uploading")}
                    mediaJobs={mediaJobs} onRetryMedia={runMediaJob}
                    onAI={aiAutofill} onAIVideo={aiAutofillVideo} aiBusy={aiBusy}
                    onSkip={() => setWizardStep(1)}
                />}
                {wizardStep === 1 && catsState === "loading" && categories.length === 0 && (
                    <View testID="post-categories-loading" style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 56, paddingHorizontal: 4 }}>
                        <ActivityIndicator color={palette.primary} />
                        <Text style={{ fontSize: 16, color: palette.textMuted }}>{t("جاري التحميل...")}</Text>
                    </View>
                )}
                {wizardStep === 1 && catsState === "error" && categories.length === 0 && (
                    <View testID="post-categories-error" style={{ gap: 10, padding: 16, borderRadius: 16, borderWidth: 1, borderColor: palette.danger, backgroundColor: palette.surface, marginBottom: 12 }}>
                        <Text accessibilityRole="alert" style={{ fontSize: 16, color: palette.danger }}>{t("تعذر تحميل الفئات")}</Text>
                        <TouchableOpacity testID="post-categories-retry" accessibilityRole="button" accessibilityLabel={t("إعادة المحاولة")}
                            onPress={() => setCatsRetry(n => n + 1)}
                            style={{ alignSelf: "flex-start", minHeight: 48, justifyContent: "center", paddingHorizontal: 18, borderRadius: 999, borderWidth: 2, borderColor: palette.borderStrong }}>
                            <Text style={{ fontSize: 16, fontWeight: "800", color: palette.primaryText }}>{t("إعادة المحاولة")}</Text>
                        </TouchableOpacity>
                    </View>
                )}
                {wizardStep === 1 && <Step1
                    categories={categories}
                    errors={shownErrors} funnel={funnel}
                    form={form} setForm={setForm} drafts={createDrafts}
                    lastCategory={lastCategory}
                    onResumeDraft={draft => { resetErrorGate(); applyDraft(draft); }}
                    onDiscardDraft={draft => discardDraft(draft)}
                    onSectionLayout={(key, y) => { sectionY.current[key] = y; }}
                    onAdvance={scrollAdvance} onResetErrorGate={resetErrorGate}
                    onClearErrors={(keys) => setFieldErrors(er => {
                      const next = { ...er };
                      keys.forEach(k => { delete next[k]; });
                      return next;
                    })}
                />}
                {(form.category || editId) && wizardStep >= 2 ? <Step2
                    wizardStep={wizardStep}
                    form={form} setForm={setForm} cat={cat} categories={categories}
                    country={country} user={user} errors={shownErrors} onFieldErrors={setFieldErrors}
                    titleRef={titleRef} descRef={descRef}
                    onSectionLayout={(key, y) => { sectionY.current[key] = y; }}
                    onAdvance={scrollAdvance} onFieldBlur={onFieldBlur}
                    aiReview={aiReview} setAiReview={setAiReview} funnel={funnel}
                    qualityWarnings={qualityWarnings}
                    identifierValue={identifierValue}
                    setIdentifierValue={setIdentifierValue}
                    identifierClear={identifierClear}
                    setIdentifierClear={setIdentifierClear}
                    existingIdentifiers={existingIdentifiers}
                    editId={editId}
                    onDiscardCurrent={() => showFeedback(
                      t("حذف المسودة"), t("هل تريد حذف المسودة الحالية نهائيًا؟"),
                      [{ text: t("إلغاء"), style: "cancel" },
                       { text: t("حذف"), style: "destructive", onPress: () => discardDraft(null) }])}
                    uploadingModel={uploadingModel} onPickModel3D={pickModel3D}
                    onUseLocation={useMyLocation}
                    setErr={setErr}
                /> : wizardStep >= 2 ? <Text style={s.formatHint} testID="post-pick-category-hint">{t("اختر الفئة للمتابعة")}</Text> : null}
                {/* Safety copy lives at the end of the form, not in
                    the sticky publish bar where it crowded the CTA. */}
                {wizardStep === 5 && <View style={{ marginTop: 18 }}>
                    <SafetyNoticeMobile testID="posting-safety-notice" />
                </View>}
            </ScrollView>

            <View style={[s.bottomBar, {
      paddingBottom: Math.max(insets.bottom, 12),
      backgroundColor: hexWithAlpha(palette.surface,
        themeCtx.isDark ? LIQUID_MOTION.glassAlphaDark
          : LIQUID_MOTION.glassAlphaLight)
    }]}>
                    <View style={s.readinessRow} testID="post-readiness">
                        <TouchableOpacity onPress={() => setReadinessOpen(v => !v)} testID="post-readiness-toggle"
                            accessibilityState={{ expanded: readinessOpen }}
                            style={{ flexDirection: "row", alignItems: "center", gap: 4, minHeight: 48 }} accessibilityRole="button">
                            <ChevronDown size={20} color={palette.primary} />
                            <Text style={s.readinessText}>{`${t("جاهزية الإعلان")} — ${t("اكتمل")} ${readinessDone} ${t("من")} ${readinessTotal} ${t("عناصر مطلوبة")}`}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={() => setPreviewOpen(true)} style={s.previewBtn} testID="post-preview-btn" accessibilityRole="button">
                            <Eye size={20} color={palette.primary} />
                            <Text style={s.previewBtnText}>{t("معاينة")}</Text>
                        </TouchableOpacity>
                    </View>
                    {readinessOpen && <>
                    <View testID="post-readiness-checklist"
                        style={{ marginBottom: 6, flexDirection: "row", flexWrap: "wrap" }}>
                        {readiness.map(item => (
                          <TouchableOpacity key={item.key} onPress={() => goToReadiness(item.key)}
                            testID={`post-readiness-item-${item.key}`} accessibilityRole="button"
                            style={{ width: "50%", minHeight: 48, flexDirection: "row", alignItems: "center", gap: 4 }}>
                            {item.done ? <Check size={16} color={palette.success} /> : <Circle size={16} color={palette.textMuted} />}
                            <Text style={[s.readinessText, { color: item.done ? palette.success : palette.textMuted }]}>
                              {`${readinessLabels[item.key] || item.key}${item.optional && !item.done ? ` — ${t("اختياري")}` : ""}`}
                            </Text>
                          </TouchableOpacity>
                        ))}
                    </View>
                    {discovery ? <View testID="post-discovery-readiness" style={{ marginBottom: 6 }}>
                        <Text style={s.readinessText}>{`${t("جاهزية الظهور والاكتشاف")}: ${discovery.quality_score ?? ""}`}</Text>
                        {!!discovery.missing?.length && <Text style={s.readinessText}>{`${t("أكمل هذه العناصر")}: ${discovery.missing.join(" · ")}`}</Text>}
                        <Text style={[s.readinessText, { color: palette.textMuted }]}>{t("تقييم من حقائق الإعلان الحالية فقط؛ لا يضمن ترتيبًا أو فهرسة.")}</Text>
                    </View> : null}
                    </>}
                    {err ? <Text style={s.errText}>{err}</Text> : null}
                    {readinessOpen && <TouchableOpacity onPress={previewDiscovery} disabled={discoveryBusy || busy} style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 8, opacity: discoveryBusy || busy ? 0.5 : 1 }} accessibilityRole="button" testID="post-discovery-preview">
                        <Sparkles size={18} color={palette.primary} />
                        <Text style={[s.readinessText, { color: palette.primaryText }]}>{discoveryBusy ? t("جاري التقييم...") : discovery ? t("تحديث تقييم الظهور") : t("تقييم ظهور الإعلان")}</Text>
                    </TouchableOpacity>}
                    <View style={{ flexDirection: "row", gap: 8 }}>
                    {wizardStep > 0 && <Pressable onPress={wizardBack}
                        style={[s.submitBtn, { flex: 1, backgroundColor: palette.surface }]}
                        testID="post-back-btn" accessibilityRole="button">
                        <Text style={[s.submitText, { color: palette.text }]}>{t("رجوع")}</Text>
                    </Pressable>}
                    {wizardStep < 5 && <Pressable onPress={wizardNext}
                        style={[s.submitBtn, { flex: 2 }]}
                        testID="post-next-btn" accessibilityRole="button">
                        <View style={[StyleSheet.absoluteFillObject, { backgroundColor: palette.primary }]} />
                        <Text style={s.submitText}>{t("متابعة")}</Text>
                    </Pressable>}
                    {wizardStep === 5 && <Pressable onPress={submit} disabled={busy} style={[s.submitBtn, { flex: 2, overflow: "hidden" }, busy && { opacity: 0.85 }]} testID="post-publish-btn" accessibilityRole="button" accessibilityState={{ disabled: busy, busy }}>
                        <View style={[StyleSheet.absoluteFillObject, { backgroundColor: palette.primary }]} />
                        {busy ? <ButtonProgressBar color={palette.lime} testID="post-publish-progress" /> : null}
                        {busy ? <ActivityIndicator color={palette.onPrimary} /> : <>
                                <Check size={20} color={palette.onPrimary} />
                                <Text style={s.submitText}>{editId ? t("حفظ التعديلات") : t("نشر الإعلان")}</Text>
                            </>}
                    </Pressable>}
                    </View>
                </View>
            <PreviewModal visible={previewOpen} onClose={() => setPreviewOpen(false)}
                form={form} cat={cat} user={user} />
        </KeyboardAvoidingView>;
}

// =============== STEP 1: Entry Cards (6 cards, mirrors web premium flow) ===============
// Category block of the one-screen journey (design §2): drafts,
// category grid/search folding to a summary, intent, subcategory,
// format. Media lives once, above; details reveal inline below.
function Step1({
  categories, form, setForm, drafts, lastCategory,
  onResumeDraft, onDiscardDraft, onSectionLayout,
  errors = {}, funnel = () => {}, onAdvance = () => {},
  onResetErrorGate = () => {}, onClearErrors = () => {},
}) {
  const palette = paletteOf(recOf(useThemeMode()).palette); const s = makeStyles(palette);
  const t = tOf(recOf(useI18n()).t);
  const [q, setQ] = useState("");
  const [subQ, setSubQ] = useState("");
  // Hierarchy + design §2: the category decision comes first and,
  // once made, folds into one summary row; search or the summary's
  // change button reopens the grid in place. Format and saved
  // drafts are secondary and sit below the decision.
  const [catOpen, setCatOpen] = useState(false);
  const [draftsOpen, setDraftsOpen] = useState(false);
  const rootYRef = useRef(0);
  const childYRef = useRef({});
  const reportChild = (key) => {
    if (typeof childYRef.current[key] === "number") {
      onSectionLayout?.(key, rootYRef.current + childYRef.current[key]);
    }
  };
  const childLayout = (key) => (e) => {
    childYRef.current[key] = e.nativeEvent.layout.y;
    reportChild(key);
  };
  const cat = categories.find(c => c.key === form.category);
  const chosenSub = cat?.subcategories?.find(x => x.key === form.subcategory);
  const nq = normalizeSearchText(q);
  const visibleCats = categories.filter(c => c.key !== "all" && c.key !== "auctions").filter(c => {
    if (!nq) return true;
    const hay = normalizeSearchText([c.name, c.name_ar, c.key,
      ...(c.subcategories || []).map(x => `${x.name || ""} ${x.name_ar || ""}`)].join(" "));
    return hay.includes(nq);
  });
  const showGrid = !form.category || catOpen || Boolean(nq);
  const subs = (cat?.subcategories || []).filter(sub => {
    const ns = normalizeSearchText(subQ);
    if (!ns) return true;
    return normalizeSearchText(`${sub.name || ""} ${sub.name_ar || ""} ${sub.key}`).includes(ns);
  });
  // Next unfinished decision after a category pick. Photos/AI sit
  // above the category block, so a completed decision advances to
  // the identity specs (taxonomy), not back up to media.
  const nextAfterCategory = (key, subKey, intentKey) =>
    nextPostingSection("category", {
      category: key,
      hasIntent: Boolean(intentKey),
      hasSubcategories: Boolean(
        categories.find(c => c.key === key)?.subcategories?.length),
      hasSubcategory: Boolean(subKey),
    });
  const advanceAfterCategory = (key, extra = {}) => {
    onAdvance(nextAfterCategory(key, extra.subcategory || "",
      extra.custom?.post_type
        || (key === form.category ? form.custom_fields?.post_type : "")));
  };
  const pickCategory = (key, extra = {}) => {
    // Preserve compatible typed fields; confirm only on real loss.
    const { fields: kept, dropped } = preserveCompatibleFields({
      categories, categoryKey: key, subcategoryKey: extra.subcategory || "",
      customFields: form.custom_fields || {},
    });
    const apply = () => {
      funnel("posting_category_selected", key);
      hapticSelection();
      onResetErrorGate();
      setCatOpen(false);
      setQ("");
      setForm(f => {
        const cf = {
          ...kept,
          ...(f.format === "story" ? { is_story: true } : {}),
          ...(f.format === "auction" ? { is_auction: true } : {}),
          ...(extra.custom || {}),
        };
        if (cf.is_auction && !cf.auction_duration && !cf.end_date) {
          cf.auction_duration = "7_days";
        }
        const mirror = { services: "service_type", livestock: "animal_type", realestate: "property_type" }[key];
        // Jobs (4J-1): subcategory is the sector, intent is post_type.
        const rawSub = extra.subcategory || "";
        const sub = ["job_offer", "job_seeker"].includes(rawSub)
          ? "general_jobs" : rawSub;
        if (mirror && sub) cf[mirror] = sub;
        return { ...f, category: key, subcategory: sub, custom_fields: cf,
          format: extra.format !== undefined ? extra.format : f.format };
      });
      setSubQ("");
      onClearErrors(["category", "subcategory", "intent"]);
      // Advance to the next unfinished decision, never leave the
      // user staring at the grid they just answered.
      advanceAfterCategory(key, extra);
    };
    if (dropped.length && form.category && form.category !== key) {
      showFeedback(t("تغيير الفئة"),
        `${t("تغيير الفئة سيحذف هذه الحقول غير المتوافقة:")} ${droppedFieldLabels(dropped, categories).join("، ")}\n${t("سيتم الاحتفاظ بالصور والموقع والتواصل وبقية الحقول. متابعة؟")}`,
        [{ text: t("إلغاء"), style: "cancel" },
         { text: t("متابعة"), onPress: apply }]);
      return;
    }
    apply();
  };
  const pickSubcategory = (key) => {
    hapticSelection();
    onResetErrorGate();
    const mirror = { services: "service_type", livestock: "animal_type", realestate: "property_type" }[form.category];
    // Prune fields belonging to the previous subcategory
    // (boat_type must not ride into a car listing).
    const kept = preserveCompatibleFields({
      categories, categoryKey: form.category, subcategoryKey: key,
      customFields: form.custom_fields || {},
    }).fields;
    setForm(f => ({ ...f, subcategory: key,
      custom_fields: mirror ? { ...kept, [mirror]: key } : kept }));
    onClearErrors(["subcategory"]);
    onAdvance(nextPostingSection("subcategory", {
      category: form.category,
      hasIntent: Boolean(form.custom_fields?.post_type),
    }));
  };
  const setIntent = (key) => {
    hapticSelection();
    onResetErrorGate();
    setForm(f => ({
      ...f,
      custom_fields: { ...f.custom_fields, post_type: key },
      subcategory: f.subcategory,
    }));
    onClearErrors(["intent"]);
    onAdvance(nextPostingSection("intent", {
      category: form.category,
      hasSubcategories: Boolean(cat?.subcategories?.length),
      hasSubcategory: Boolean(form.subcategory),
    }));
  };
  const lastCat = lastCategory && categories.find(c => c.key === lastCategory.category);
  const lastSub = lastCat?.subcategories?.find(x => x.key === lastCategory?.subcategory);

  return <View onLayout={e => {
              rootYRef.current = e.nativeEvent.layout.y;
              onSectionLayout?.("category", e.nativeEvent.layout.y);
              reportChild("intent");
              reportChild("subcategory");
            }}>
            <Text style={s.stageQuestion}>{t("ما الذي تريد نشره؟")}</Text>

            {form.category && !showGrid ? (
              <View testID="post-selected-category">
              <View style={s.summaryCard} testID="post-category-chosen">
                <View style={s.catIcon}>
                    <CategoryIcon categoryKey={form.category} size={24} color={palette.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={s.summaryValue} numberOfLines={1}>
                    {cat?.name || cat?.name_ar || form.category}
                    {chosenSub ? ` › ${chosenSub.name || chosenSub.name_ar || chosenSub.key}` : ""}
                  </Text>
                  <Text style={s.summarySub}>{t("التصنيف")}</Text>
                </View>
                <TouchableOpacity onPress={() => setCatOpen(true)}
                    style={s.summaryChangeBtn} testID="post-category-edit"
                    accessibilityRole="button" accessibilityLabel={t("تغيير الفئة")}
                    accessibilityState={{ expanded: false }}>
                  <Text style={s.summaryChangeText} testID="post-category-toggle">{t("تغيير")}</Text>
                  <ChevronDown size={16} color={palette.primary} />
                </TouchableOpacity>
              </View>
              </View>
            ) : <>
            <View style={s.searchPill}>
                <Search size={18} color={palette.textMuted} />
                <TextInput value={q} onChangeText={(v) => setQ(textOf(v, 2000))} placeholder={t("ابحث بالاسم أو المرادف...")}
                    placeholderTextColor={palette.textMuted} style={s.searchInput} testID="post-category-search" maxLength={2000}
                    returnKeyType="search" accessibilityLabel={t("ابحث عن الفئة")} />
            </View>
            <View style={s.catGrid}>
                {visibleCats.map(c => {
                  const active = c.key === form.category;
                  return <TouchableOpacity key={c.key} onPress={() => pickCategory(c.key)}
                      style={[s.catCard, active && s.catCardActive]} testID={`post-category-${c.key}`} accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      accessibilityLabel={c.name || c.name_ar || c.key}>
                    <View style={[s.catIcon, active && s.catIconActive]}>
                      <CategoryIcon categoryKey={c.key} size={26} color={active ? palette.onPrimary : palette.primary} />
                    </View>
                    <Text style={s.catName} numberOfLines={2}>{c.name || c.name_ar}</Text>
                    {active && <Check size={18} color={palette.primary} />}
                  </TouchableOpacity>;
                })}
            </View>
            {visibleCats.length === 0 && (
              <Text style={s.formatHint} testID="post-category-empty">{t("لا توجد نتائج")}</Text>
            )}

            {lastCat && form.category !== lastCat.key && <TouchableOpacity
                style={s.lastCatCard} testID="post-last-category"
                onPress={() => pickCategory(lastCat.key, {
                  subcategory: lastSub?.key || "",
                  format: lastCategory.format || null,
                  custom: {
                    ...(lastCategory.post_type ? { post_type: lastCategory.post_type } : {}),
                    ...(lastCategory.format === "story" ? { is_story: true } : {}),
                    ...(lastCategory.format === "auction" ? { is_auction: true } : {}),
                  },
                })} accessibilityRole="button">
                <RotateCcw size={18} color={palette.primary} />
                <Text style={s.lastCatText}>{`${t("آخر فئة نشرت فيها:")} ${lastCat.name || lastCat.name_ar}${lastSub ? ` › ${lastSub.name || lastSub.name_ar}` : ""}`}</Text>
            </TouchableOpacity>}
            </>}
            {!!errors.category && <Text style={s.fieldError} accessibilityLiveRegion="polite">{errors.category}</Text>}

            {(form.category === "jobs" || form.category === "services") && <View
                onLayout={childLayout("intent")}
                style={[s.postTypeBox, errors.intent && { borderColor: palette.danger, borderWidth: 1.5 }]}
                testID="post-intent-panel">
                <Text style={s.postTypeTitle}>{t("نية النشر")}</Text>
                {!!errors.intent && <Text style={s.fieldError}>{errors.intent}</Text>}
                <View style={s.postTypeRow}>
                    {(form.category === "jobs"
                      ? [{ key: "offer", label: t("عرض وظيفة") }, { key: "seeker", label: t("باحث عن عمل") }]
                      : [{ key: "offer", label: t("تقديم خدمة") }, { key: "request", label: t("طلب خدمة") }]
                    ).map(opt => {
                      const active = form.custom_fields?.post_type === opt.key;
                      return <TouchableOpacity key={opt.key} onPress={() => setIntent(opt.key)}
                          style={[s.postTypeBtn, active && s.postTypeBtnActive]} testID={`post-intent-${opt.key}`} accessibilityRole="button"
                          accessibilityState={{ selected: active }}>
                        <Text style={[s.postTypeBtnLabel, active && { color: palette.onPrimary }]}>{opt.label}</Text>
                      </TouchableOpacity>;
                    })}
                </View>
            </View>}

            {cat && cat.subcategories?.length > 0 && <View onLayout={childLayout("subcategory")}>
                <Text style={s.sectionTitle}>{t("التصنيف الفرعي")}</Text>
                {!!errors.subcategory && <Text style={s.fieldError} accessibilityLiveRegion="polite">{errors.subcategory}</Text>}
                {cat.subcategories.length > 8
                  ? <Select hideLabel label={t("التصنيف الفرعي")}
                      valueLabel={chosenSub ? (chosenSub.name || chosenSub.name_ar || chosenSub.key) : ""}
                      placeholder={t("اختر التصنيف الفرعي")}
                      selectedKey={form.subcategory || undefined}
                      options={cat.subcategories.map(sub => ({
                        key: sub.key, label: sub.name || sub.name_ar || sub.key,
                        testID: `post-subcategory-${sub.key}`,
                      }))}
                      labels={{ close: t("إغلاق"), search: t("ابحث..."),
                        empty: t("لا توجد نتائج"), loading: t("جاري التحميل..."),
                        retry: t("إعادة المحاولة") }}
                      testID="post-subcategory-picker"
                      onChange={o => { if (o && o.key !== undefined) pickSubcategory(o.key); }} />
                  : <View style={s.chipWrap}>
                    {subs.map(sub => {
                      const active = sub.key === form.subcategory;
                      return <TouchableOpacity key={sub.key} onPress={() => pickSubcategory(sub.key)}
                          style={[s.subChip, active && s.subChipActive]} testID={`post-subcategory-${sub.key}`} accessibilityRole="button"
                          accessibilityState={{ selected: active }}>
                        <CategoryIcon categoryKey={form.category} subcategoryKey={sub.key} size={16} color={active ? palette.onPrimary : palette.primaryText} />
                        <Text style={[s.subChipText, active && { color: palette.onPrimary }]}>{sub.name || sub.name_ar || sub.key}</Text>
                        {active && <Check size={16} color={palette.onPrimary} />}
                      </TouchableOpacity>;
                    })}
                </View>}
            </View>}

            {/* Secondary paths, below the category decision:
                format and saved drafts (folded). The AI shortcut
                lives once, with the photos above. */}
            <View style={[s.chipWrap, { marginTop: 16 }]} testID="post-format-chips">
                <TouchableOpacity testID="post-entry-story" accessibilityState={{ selected: form.format === "story" }}
                    onPress={() => setForm(f => ({ ...f, format: f.format === "story" ? null : "story",
                      custom_fields: { ...f.custom_fields, is_story: f.format === "story" ? undefined : true, is_auction: undefined } }))}
                    style={[s.subChip, form.format === "story" && s.subChipActive]} accessibilityRole="button">
                    <Clapperboard size={18} color={form.format === "story" ? palette.onPrimary : palette.primaryText} />
                    <Text style={[s.subChipText, form.format === "story" && { color: palette.onPrimary }]}>{t("نشر ستوري")}</Text>
                </TouchableOpacity>
                <TouchableOpacity testID="post-entry-auction" accessibilityState={{ selected: form.format === "auction" }}
                    onPress={() => setForm(f => ({ ...f, format: f.format === "auction" ? null : "auction",
                      custom_fields: { ...f.custom_fields, is_auction: f.format === "auction" ? undefined : true, is_story: undefined } }))}
                    style={[s.subChip, form.format === "auction" && s.subChipActive]} accessibilityRole="button">
                    <Gavel size={18} color={form.format === "auction" ? palette.onPrimary : palette.primaryText} />
                    <Text style={[s.subChipText, form.format === "auction" && { color: palette.onPrimary }]}>{t("إنشاء مزاد")}</Text>
                </TouchableOpacity>
                </View>
            {form.format === "story" && <Text style={s.formatHint}>{t("وضع الستوري — فيديو قصير فقط")}</Text>}
            {form.format === "auction" && <Text style={s.formatHint}>{t("صيغة مزاد: اختر الفئة الحقيقية ثم حدد سعر البداية والمدة")}</Text>}


            {drafts.length > 0 && <View style={[s.draftBox, { marginTop: 14 }]} testID="post-draft-list">
                <TouchableOpacity onPress={() => setDraftsOpen(v => !v)}
                    testID="post-drafts-toggle" accessibilityRole="button"
                    accessibilityState={{ expanded: draftsOpen }}
                    style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 48 }}>
                  <Text style={s.sectionTitle}>{`${t("مسوداتك المحفوظة")} (${drafts.length})`}</Text>
                  <ChevronDown size={20} color={palette.textMuted} />
                </TouchableOpacity>
                {draftsOpen && drafts.map(draft => {
                  const dCat = categories.find(c => c.key === draft.category);
                  return <View key={draft.id} style={s.draftRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={s.draftTitle} numberOfLines={1}>{draft.title || dCat?.name || dCat?.name_ar || t("مسودة بدون عنوان")}</Text>
                      <Text style={s.draftSub}>{`${(draft.images || []).length} ${t("صورة")} · ${draft.city || ""}`}</Text>
                    </View>
                    <TouchableOpacity style={s.draftResumeBtn} onPress={() => onResumeDraft(draft)} testID={`post-resume-draft-${draft.id}`} accessibilityRole="button">
                      <RotateCcw size={16} color={palette.onPrimary} />
                      <Text style={s.draftResumeText}>{t("استئناف المسودة")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("حذف المسودة")} style={s.draftDeleteBtn} onPress={() => showFeedback(
                      t("حذف المسودة"), t("هل تريد حذف هذه المسودة نهائيًا؟"),
                      [{ text: t("إلغاء"), style: "cancel" },
                       { text: t("حذف"), style: "destructive", onPress: () => onDiscardDraft(draft) }])}
                      testID={`post-delete-draft-${draft.id}`}>
                      <Trash2 size={18} color={palette.danger} />
                    </TouchableOpacity>
                  </View>;
                })}
            </View>}

        </View>;
}
function MediaJobs({ jobs, onRetry }) {
  const palette = paletteOf(recOf(useThemeMode()).palette); const s = makeStyles(palette);
  const t = tOf(recOf(useI18n()).t);
  if (!jobs?.length) return null;
  return <View style={s.mediaJobsBox}>
    {jobs.map(job => <View key={job.id} style={s.mediaJobRow}>
      {job.status === "uploading" ? <ActivityIndicator size="small" color={palette.primary} />
        : <Text style={s.mediaJobError}>!</Text>}
      <Text style={s.mediaJobText}>{job.kind === "video" ? t("فيديو") : t("صورة")} — {job.status === "uploading" ? t("جاري الرفع...") : t("فشل الرفع")}</Text>
      {job.status === "failed" && <TouchableOpacity onPress={() => onRetry(job)} style={s.mediaRetryBtn} testID={`post-media-retry-${job.id}`} accessibilityRole="button">
        <Text style={s.mediaRetryText}>{t("إعادة المحاولة")}</Text>
      </TouchableOpacity>}
    </View>)}
  </View>;
}
function EntryCard({
  Icon,
  label,
  sub,
  bg,
  accent,
  onPress
}) {
  const palette = paletteOf(recOf(useThemeMode()).palette); const s = makeStyles(palette);
  return <TouchableOpacity onPress={onPress} style={s.entryCard} activeOpacity={0.85} accessibilityRole="button">
            <View style={[StyleSheet.absoluteFillObject, { backgroundColor: palette.primaryTintBg }]} />
            <Icon size={28} color={accent} strokeWidth={2.1} />
            <Text style={[s.entryLabel, {
      color: accent
    }]} numberOfLines={1}>{label}</Text>
            <Text style={s.entrySub} numberOfLines={1}>{sub}</Text>
        </TouchableOpacity>;
}

// =============== STEP 2: Details Form ===============
// Design §1: photos first — optional, AI fill from them in one tap,
// clear skip to the category. The one and only media section.
function MediaSection({
  form, setForm, errors, onSectionLayout, onPickImage, onTakePhoto,
  uploadingImg, onPickVideo, onRemoveVideo, uploadingVid,
  mediaJobs, onRetryMedia, onAI, onAIVideo, aiBusy, onSkip,
}) {
  const palette = paletteOf(recOf(useThemeMode()).palette); const s = makeStyles(palette);
  const t = tOf(recOf(useI18n()).t);
  const cf = form.custom_fields || {};
  const isStory = form.format === "story" || cf.is_story || form.subcategory === "story";
  const [captionsOpen, setCaptionsOpen] = useState(false);
  const section = (key) => ({
    onLayout: e => onSectionLayout(key, e.nativeEvent.layout.y),
  });
  const makeCover = (index) => setForm(f => {
    const images = [...f.images];
    const [picked] = images.splice(index, 1);
    return { ...f, images: [picked, ...images] };
  });
  const hasCaptions = (form.video_captions || []).some(c => typeof c === "string" && c.trim());
  return <>
            <Text style={s.stageQuestion}>{t("الصور والفيديو")}</Text>
            <View style={s.chipWrap} testID="post-start-media-row">
                <TouchableOpacity onPress={onAI} disabled={aiBusy} style={s.subChip} testID="post-ai-entry" accessibilityRole="button">
                    <Sparkles size={18} color={palette.primary} />
                    <Text style={s.subChipText}>{t("تعبئة ذكية من صورة")}</Text>
                    {aiBusy && <ActivityIndicator size="small" color={palette.primary} />}
                </TouchableOpacity>
                <TouchableOpacity onPress={onAIVideo} disabled={aiBusy} style={s.subChip} testID="post-ai-video-entry" accessibilityRole="button">
                    <VideoIcon size={18} color={palette.primary} />
                    <Text style={s.subChipText}>{t("تعبئة ذكية من فيديو")}</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={onSkip} style={s.subChip} testID="post-media-skip" accessibilityRole="button">
                    <Text style={s.subChipText}>{t("تخطي")}</Text>
                    <ChevronDown size={20} color={palette.primary} />
                </TouchableOpacity>
            </View>
            <Text style={s.aiPrivacy} testID="post-ai-privacy-disclosure">
              {t("عند استخدام التعبئة الذكية تُرسل نسخة مضغوطة منزوعة بيانات الموقع من الصورة إلى مزود ذكاء اصطناعي خارجي لتحليلها. تجنب الوجوه والوثائق ولوحات الأرقام. النشر اليدوي متاح دائمًا ومجاني.")}
            </Text>
            {/* Media strip: reorder, explicit cover, per-file retry. */}
            <View {...section("media")}>
            <Field label="">
                <View style={{ flexDirection: "row", gap: 10 }}>
                    <TouchableOpacity onPress={onTakePhoto} style={s.imgBtn} testID="post-stage1-camera" accessibilityRole="button">
                        <Camera size={26} color={palette.primary} />
                        <Text style={s.imgBtnText}>{t("التقط")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={onPickImage} style={s.imgBtn} testID="post-stage1-gallery" accessibilityRole="button">
                        <ImageIcon size={26} color={palette.primary} />
                        <Text style={s.imgBtnText}>{`${t("من المعرض")} (${form.images.length}/30)`}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={onPickVideo} style={[s.imgBtn, isStory && { borderColor: palette.primary, borderWidth: 1.5 }]} testID="post-pick-video-btn" accessibilityRole="button">
                        <VideoIcon size={24} color={isStory ? palette.primaryText : palette.primaryText} />
                        <Text style={s.imgBtnText}>{`${t("فيديو")} (${(form.videos || []).length}/5)`}</Text>
                    </TouchableOpacity>
                </View>
                <MediaStorageCapsMobile />
                {(uploadingImg || uploadingVid) && <ActivityIndicator color={palette.primary} style={{ marginTop: 8 }} />}
                <MediaJobs jobs={mediaJobs} onRetry={onRetryMedia} />
                {form.images.length > 0 && <SortableImages
                    images={form.images} palette={palette}
                    labels={{
                        cover: t("الرئيسية"),
                        remove: t("إزالة الصورة"),
                        makeCover: t("جعلها صورة رئيسية"),
                        moveBack: t("نقل للخلف"),
                        moveForward: t("نقل للأمام"),
                    }}
                    onReorder={(images) => setForm(f => ({ ...f, images }))}
                    onRemove={(i) => setForm(f => ({ ...f, images: f.images.filter((_, k) => k !== i) }))}
                    onMakeCover={makeCover} />}
                {form.images.length > 1 && <Text style={s.formatHint}>{t("اسحب صورة مطولًا لترتيبها، أو استخدم الأسهم. الأولى هي الرئيسية")}</Text>}
                {(form.videos || []).length > 0 && <TouchableOpacity
                    onPress={() => setCaptionsOpen(v => !v)} testID="post-captions-toggle"
                    accessibilityState={{ expanded: captionsOpen || hasCaptions }}
                    style={s.foldToggle} accessibilityRole="button">
                    <Text style={s.foldToggleText}>{`${t("رابط ترجمة الفيديو")} (${t("اختياري")})`}</Text>
                    {(captionsOpen || hasCaptions)
                      ? <ChevronUp size={18} color={palette.primary} />
                      : <ChevronDown size={20} color={palette.primary} />}
                </TouchableOpacity>}
                {(form.videos || []).map((url, i) => (
                    <View key={`${url}-${i}`}>
                        <VideoPreview url={url} onRemove={() => onRemoveVideo(i)} testID={`post-video-preview-${i}`} />
                        {(captionsOpen || hasCaptions) && <TextInput
                            value={(form.video_captions || [])[i] || ""}
                            onChangeText={(v) => setForm(f => {
                                const next = [...(f.video_captions || [])];
                                next[i] = v.slice(0, 2048);
                                return { ...f, video_captions: next };
                            })}
                            maxLength={2048} style={s.input}
                            autoCapitalize="none" autoCorrect={false} keyboardType="url"
                            accessibilityLabel={t("رابط ترجمة الفيديو")}
                            placeholder={t("رابط ترجمة WebVTT (.vtt) اختياري")}
                            placeholderTextColor={palette.textMuted}
                            testID={`post-video-captions-${i}`}
                        />}
                    </View>
                ))}
                {!!errors.video && <Text style={s.fieldError}>{errors.video}</Text>}
            </Field>
            </View>

        </>;
}

function Step2({
  form, setForm, cat, categories, country, user, errors, titleRef, descRef,
  onSectionLayout, onAdvance = () => {}, onFieldBlur = () => {},
  aiReview, setAiReview, funnel = () => {}, qualityWarnings = [],
  onDiscardCurrent,
  uploadingModel, onPickModel3D, onUseLocation, setErr,
  identifierValue, setIdentifierValue, identifierClear,
  setIdentifierClear, existingIdentifiers, editId, onFieldErrors,
  wizardStep = 5,
}) {
  const palette = paletteOf(recOf(useThemeMode()).palette); const s = makeStyles(palette);
  const t = tOf(recOf(useI18n()).t);
  const [locationOpen, setLocationOpen] = useState(true);
  const [contactOpen, setContactOpen] = useState(true);
  // A required field must never stay folded after a failed publish:
  // open the location/contact panel when its error appears.
  useEffect(() => { if (errors.location) setLocationOpen(true); }, [errors.location]);
  useEffect(() => { if (errors.contact) setContactOpen(true); }, [errors.contact]);
  const [priceMoreOpen, setPriceMoreOpen] = useState(false);
  const [readinessMoreOpen, setReadinessMoreOpen] = useState(false);
  const update = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const updateCF = (k, v) => setForm(f => ({ ...f, custom_fields: { ...f.custom_fields, [k]: v } }));
  const cf = form.custom_fields || {};
  const sub = cat?.subcategories?.find(x => x.key === form.subcategory);
  const isStory = form.format === "story" || cf.is_story || form.subcategory === "story";
  const isAuction = form.format === "auction" || cf.is_auction || form.category === "auctions";
  const auctionStart = (moneyOf(form.price || cf.starting_price || cf.starting_bid || 0) ?? 0);
  const auctionIncrement = (moneyOf(cf.min_increment || cf.bid_increment || 0) ?? 0);
  const auctionBuyNow = (moneyOf(cf.buy_now_price || 0) ?? 0);
  // Web parity: AI category suggestion from the title (debounced,
  // best-effort). Shown as a chip only when it differs from the
  // chosen category; applying preserves compatible fields and
  // confirms before dropping incompatible ones (same as step 1).
  const [catSuggestion, setCatSuggestion] = useState(null);
  useEffect(() => {
    const title = (form.title || "").trim();
    if (title.length < 4) { setCatSuggestion(null); return undefined; }
    const tid = setTimeout(async () => {
      try {
        const { data } = await api.post("/ai/suggest-category", { title });
        if (data?.category && categories.find(c => c.key === data.category)) {
          setCatSuggestion({ category: data.category, subcategory: data.subcategory || "", confidence: data.confidence ?? null });
        }
      } catch (_) { /* best-effort */ }
    }, 1200);
    return () => clearTimeout(tid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.title]);
  const applyCatSuggestion = () => {
    if (!catSuggestion) return;
    const { fields: kept, dropped } = preserveCompatibleFields({
      categories, categoryKey: catSuggestion.category,
      subcategoryKey: catSuggestion.subcategory || "",
      customFields: form.custom_fields || {},
    });
    const apply = () => setForm(f => ({ ...f, category: catSuggestion.category, subcategory: catSuggestion.subcategory || "", custom_fields: kept }));
    if (dropped.length) {
      showFeedback(t("تغيير الفئة"),
        `${t("تغيير الفئة سيحذف هذه الحقول غير المتوافقة:")} ${droppedFieldLabels(dropped, categories).join("، ")}\n${t("سيتم الاحتفاظ بالصور والموقع والتواصل وبقية الحقول. متابعة؟")}`,
        [{ text: t("إلغاء"), style: "cancel" }, { text: t("متابعة"), onPress: apply }]);
      return;
    }
    apply();
  };
  const titleSuggestion = suggestedTitle(form, cat, sub,
    { rooms: t("غرف"), areaUnit: t("م²") });
  const prevGeneratedDescRef = useRef("");
  const generateDescription = () => {
    const lines = [];
    if (form.title) lines.push(form.title);
    for (const f of (cat?.fields || []).filter(x => x.prominence === "primary"
        && !["post_type", "negotiable", "salary_min", "salary_max",
          "salary_period", "pricing_type", "rate"].includes(x.key))) {
      const v = cf[f.key];
      if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)) continue;
      const opt = (f.options_detail || []).find(o => String(o.key) === String(v));
      lines.push(`${f.label || f.label_ar || f.key}: ${opt ? (opt.label || opt.label_ar) : (Array.isArray(v) ? v.join(", ") : v)}`);
    }
    if (form.city) lines.push(`${t("المدينة")}: ${form.city}${form.district ? ` — ${form.district}` : ""}`);
    const generated = generatedDescription(lines);
    if (!generated) return;
    setForm(f => {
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
  const locationLabel = selectionPathLabel(form.location) ||
    [form.region, form.city, form.district].filter(Boolean).join(" › ");
  const contactLabel = !form.show_phone ? t("رقم الهاتف مخفي")
    : form.phone_source === "custom"
      ? (form.custom_phone || t("رقم مخصص لهذا الإعلان"))
      : (user?.phone_full || user?.phone || t("رقم الحساب"));

  const applyTaxonomyPatch = (patch, source) => {
    const next = coerceTaxonomyPatch(cat, { ...patch });
    if ("min_increment" in next) next.bid_increment = next.min_increment;
    const prevMissing = missingRequiredField(cat, form.subcategory,
      form.custom_fields || {}, ["post_type", "negotiable"]);
    const nextCf = { ...(form.custom_fields || {}), ...next };
    const nextMissing = missingRequiredField(cat, form.subcategory,
      nextCf, ["post_type", "negotiable"]);
    setForm(f => ({ ...f, custom_fields: { ...f.custom_fields, ...next } }));
    // Design §3: an identity/required PICK advances to the next
    // missing spec; completing the identity advances to the title.
    // Typing never advances: the first keystroke in a required
    // text field (electronics model, part type...) used to yank
    // the scroll to the next section mid-word.
    const pickedIdentity = source === "picker" && Object.keys(next).some(k =>
      ["brand", "model", "condition"].includes(k)
      || (cat?.fields || []).some(f => f.key === k && f.required));
    // Picker choice stays inside the current wizard step; the
    // dependent picker auto-opens inside TaxonomyFieldsMobile and
    // crossing steps is the explicit Continue tap.
    void pickedIdentity; void prevMissing; void nextMissing;
  };
  // Auction default duration actually set in state (item 4).
  useEffect(() => {
    if (!isAuction) return;
    if (!cf.auction_duration && !cf.end_date) {
      setForm(f => ({ ...f, custom_fields: { ...f.custom_fields,
        auction_duration: "7_days", end_time: undefined } }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuction]);

  const section = (key) => ({
    onLayout: e => onSectionLayout(key, e.nativeEvent.layout.y),
  });

  const rejectAi = (chipId) => {
    setAiReview(r => {
      if (!r) return r;
      if (chipId === "category") return { ...r, category_key: "", subcategory_key: "" };
      if (chipId === "subcategory") return { ...r, subcategory_key: "" };
      if (chipId === "title") return { ...r, title: "" };
      if (chipId === "description") return { ...r, description: "" };
      if (chipId === "price") return { ...r, suggested_price_range: null };
      if (chipId.startsWith("cf-")) {
        return { ...r, field_suggestions: (r.field_suggestions || []).filter(x => x.key !== chipId.slice(3)) };
      }
      return r;
    });
  };
  const aiChips = [];
  if (aiReview) {
    const conf = c => c != null ? ` · ${pctOf(finiteOf(c) * 100)}%` : "";
    const diff = (current, next) => `${current || "—"} ← ${next}`;
    const fieldLabel = key => {
      const f = (cat?.fields || []).find(x => x.key === key)
        || (categories.find(c => c.key === aiReview.category_key)?.fields || [])
          .find(x => x.key === key);
      return f?.label || f?.label_ar || f?.name || key;
    };
    const valueLabel = (key, value) => {
      if (value === undefined || value === null || value === "") return "";
      const f = (cat?.fields || []).find(x => x.key === key)
        || (categories.find(c => c.key === aiReview.category_key)?.fields || [])
          .find(x => x.key === key);
      const one = v => {
        const d = (f?.options_detail || []).find(x => String(x.key) === String(v));
        return d ? (d.label || d.label_ar || String(v)) : String(v);
      };
      return Array.isArray(value) ? value.map(one).join(", ") : one(value);
    };
    if (aiReview.category_key && aiReview.category_key !== form.category
        && categories.some(c => c.key === aiReview.category_key
          && !["auctions", "all"].includes(c.key))) {
      const c = categories.find(x => x.key === aiReview.category_key);
      const subNode = c?.subcategories?.find(x => x.key === aiReview.subcategory_key);
      aiChips.push({ id: "category", testID: "post-ai-apply-category",
        label: `${t("التصنيف")}: ${diff(cat?.name || cat?.name_ar, `${c?.name || c?.name_ar || aiReview.category_key}${subNode ? ` › ${subNode.name || subNode.name_ar}` : ""}`)}${conf(aiReview.confidence)}`,
        apply: () => {
          const { fields: kept, dropped } = preserveCompatibleFields({
            categories, categoryKey: aiReview.category_key,
            subcategoryKey: aiReview.subcategory_key || "",
            customFields: form.custom_fields || {},
          });
          const doApply = () => {
            funnel("posting_category_selected", aiReview.category_key);
            setForm(f => {
              const nextCf = { ...kept,
                ...(f.format === "story" ? { is_story: true } : {}),
                ...(f.format === "auction" ? { is_auction: true } : {}) };
              const mirror = { services: "service_type", livestock: "animal_type", realestate: "property_type" }[aiReview.category_key];
              if (mirror && aiReview.subcategory_key) nextCf[mirror] = aiReview.subcategory_key;
              return { ...f, category: aiReview.category_key,
                subcategory: aiReview.subcategory_key || "", custom_fields: nextCf };
            });
            rejectAi("category");
          };
          if (dropped.length && form.category) {
            showFeedback(t("تغيير الفئة"),
              `${t("تغيير الفئة سيحذف هذه الحقول غير المتوافقة:")} ${droppedFieldLabels(dropped, categories).join("، ")}`,
              [{ text: t("إلغاء"), style: "cancel" },
               { text: t("متابعة"), onPress: doApply }]);
          } else doApply();
        } });
    } else if (aiReview.subcategory_key && aiReview.subcategory_key !== form.subcategory) {
      const subNode = cat?.subcategories?.find(x => x.key === aiReview.subcategory_key);
      if (subNode) aiChips.push({ id: "subcategory", testID: "post-ai-apply-subcategory",
        label: `${t("التصنيف الفرعي")}: ${diff(sub?.name || sub?.name_ar, subNode.name || subNode.name_ar)}${conf(aiReview.confidence)}`,
        apply: () => {
          const mirror = { services: "service_type", livestock: "animal_type", realestate: "property_type" }[form.category];
          setForm(f => ({ ...f, subcategory: aiReview.subcategory_key,
            custom_fields: mirror ? { ...f.custom_fields, [mirror]: aiReview.subcategory_key } : f.custom_fields }));
          rejectAi("subcategory");
        } });
    }
    if (aiReview.title && aiReview.title !== form.title) {
      aiChips.push({ id: "title", testID: "post-ai-apply-title",
        label: `${t("العنوان")}: ${diff(form.title, aiReview.title)}`,
        apply: () => { update("title", aiReview.title); rejectAi("title"); } });
    }
    if (aiReview.description && aiReview.description !== form.description) {
      aiChips.push({ id: "description", testID: "post-ai-apply-description",
        label: `${t("الوصف")}: ${diff(form.description, aiReview.description)}`,
        apply: () => { update("description", aiReview.description); rejectAi("description"); } });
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
      aiChips.push({ id: "price", testID: "post-ai-apply-price",
        label: `${t("السعر")}: ${diff(form.price, rangeText)}${conf(range.confidence ?? aiReview.price_confidence)}${sample ? ` · ${sample} ${t("إعلان")}` : ""}`,
        apply: () => { update("price", String(mid)); rejectAi("price"); } });
    }
    for (const fsug of aiReview.field_suggestions || []) {
      if (String(cf[fsug.key] ?? "") === String(fsug.value)) continue;
      if (!validateAiFieldSuggestion({ categories,
        categoryKey: aiReview.category_key || form.category,
        subcategoryKey: aiReview.subcategory_key || form.subcategory,
        suggestion: fsug })) continue;
      aiChips.push({ id: `cf-${fsug.key}`, testID: `post-ai-apply-field-${fsug.key}`,
        label: `${fieldLabel(fsug.key)}: ${diff(valueLabel(fsug.key, cf[fsug.key]), valueLabel(fsug.key, fsug.value))}${conf(fsug.confidence)}`,
        apply: () => { updateCF(fsug.key, fsug.value); rejectAi(`cf-${fsug.key}`); } });
    }
  }
  const acceptAllAi = () => {
    const ordered = [...aiChips].sort((a, b) =>
      (a.id === "category" ? -1 : b.id === "category" ? 1 : 0));
    ordered.forEach(chip => chip.apply());
  };

  return <>
            {aiChips.length > 0 && <View style={s.aiReviewBox} testID="post-ai-review-panel">
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Sparkles size={18} color={palette.primaryText} />
                    <Text style={s.aiReviewTitle}>{t("اقتراحات الذكاء الاصطناعي")}</Text>
                    <TouchableOpacity onPress={acceptAllAi} testID="post-ai-accept-all"
                      style={{ marginStart: "auto" }} accessibilityRole="button">
                        <Text style={s.aiReviewDismiss}>{t("قبول الكل")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => setAiReview(null)} testID="post-ai-review-dismiss" accessibilityRole="button">
                        <Text style={s.aiReviewDismiss}>{t("إغلاق")}</Text>
                    </TouchableOpacity>
                </View>
                <Text style={s.formatHint}>{t("اضغط أي اقتراح لتطبيقه — لن يُستبدل ما كتبته دون اختيارك")}</Text>
                <View style={s.chipWrap}>
                    {aiChips.map(chip => <View key={chip.id} style={[s.aiChip, { flexDirection: "row", alignItems: "center", gap: 6 }]}>
                        <TouchableOpacity onPress={chip.apply} testID={chip.testID} accessibilityRole="button">
                            <Text style={s.aiChipText}>{chip.label}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("رفض الاقتراح")} onPress={() => rejectAi(chip.id)}
                            testID={`${chip.testID}-reject`} hitSlop={6}>
                            <X size={16} color={palette.danger} />
                        </TouchableOpacity>
                    </View>)}
                </View>
            </View>}
            {isStory && <View style={s.storyBanner}>
                    <Film size={22} color={palette.primaryText} />
                    <View style={{ flex: 1 }}>
                        <Text style={s.storyBannerText}>{t("وضع الستوري — فيديو قصير فقط")}</Text>
                        <Text style={s.storyBannerSub}>{t("ارفع فيديو قصير + عنوان + سعر + مدينة. لا حاجة لتفاصيل كثيرة.")}</Text>
                    </View>
                </View>}
            {cf.is_auction && <View style={[s.storyBanner, { backgroundColor: palette.primaryTintBg, borderColor: palette.warning }]}>
                    <Gavel size={22} color={palette.warning} />
                    <View style={{ flex: 1 }}>
                        <Text style={s.storyBannerText}>{t("وضع المزاد")}</Text>
                        <Text style={s.storyBannerSub}>{t("السعر الذي ستضعه = السعر الابتدائي للمزايدة")}</Text>
                    </View>
                </View>}

            {/* Category/intent/subcategory errors render once, in
                the category block above — never repeated here. */}
            {!!onDiscardCurrent && <TouchableOpacity onPress={onDiscardCurrent}
                testID="post-discard-current-draft" style={{ alignSelf: "flex-start", marginBottom: 10 }} accessibilityRole="button">
                <Text style={[s.fieldError, { color: palette.danger }]}>{t("حذف المسودة")}</Text>
            </TouchableOpacity>}

            {isAuction && <View {...section("price")} />}
            {[2, 3].includes(wizardStep) && <View {...section("taxonomy")}>
            {cat && form.subcategory !== "story" && <TaxonomyFieldsMobile
                category={cat}
                subcategory={form.subcategory}
                value={form.custom_fields}
                onChange={applyTaxonomyPatch}
                title={t("تفاصيل الفئة")}
                testID={`${form.category}-details-box`}
                excludeKeys={[
                  ...(isAuction
                    ? ["post_type", "negotiable", "starting_bid", "end_date", "min_increment"]
                    : ["post_type", "negotiable"]),
                  // One title for jobs + market salary currency.
                  ...(form.category === "jobs" ? ["job_title", "salary_currency"] : []),
                ]}
                forceMoreOpen={Object.keys(errors).some(k => k.startsWith("cf_"))}
                errors={Object.fromEntries(Object.entries(errors)
                  .filter(([k]) => k.startsWith("cf_"))
                  .map(([k, v]) => [k.slice(3), v]))}
                context={{ title: form.title, city: form.city,
                  sellerType: sellerTypeDefault(user), startingBid: form.price }}
                currency={country?.currency_code || form.currency || ""}
                onMoreToggle={() => funnel("posting_more_details_opened")}
                stepPart={wizardStep === 2 ? "details" : "price"}
            >
                {isAuction && wizardStep === 3 && <>
                    <Text style={s.taxonomyHint}>{t("مدة المزاد من يوم إلى 7 أيام كحد أقصى؛ وينتهي تلقائيًا ويُنقل إلى ملفك الشخصي.")}</Text>
                    <View style={s.taxonomyRow}>
                        <View style={s.taxonomyCell}>
                            <Text style={s.taxonomyLabel}>{t("سعر البداية") + ` (${country?.currency_code || form.currency || ""}) *`}</Text>
                            <TextInput value={form.price || ""} accessibilityLabel={t("سعر البداية")} onChangeText={v => setForm(f => ({
                                ...f, price: toLatinDigits(v).replace(/[^0-9.]/g, ""),
                                custom_fields: { ...f.custom_fields,
                                  starting_price: undefined, starting_bid: undefined },
                              }))} keyboardType="numeric" placeholderTextColor={palette.textMuted}
                              style={[s.input, errors.price && s.inputError]} testID="post-auction-start-price" maxLength={2000} />
                        </View>
                        <View style={s.taxonomyCell} />
                    </View>
                    {!!errors.price && <Text style={s.fieldError}>{errors.price}</Text>}
                    <Text style={s.taxonomyLabel}>{t("مدة المزاد")}</Text>
                    <View style={s.chipWrap} testID="post-auction-duration-selector">
                        {[["3_days", t("3 أيام")], ["5_days", t("5 أيام")],
                          ["7_days", t("7 أيام")], ["custom_date", t("تاريخ مخصص")]].map(([mode, label]) => {
                          const active = (cf.auction_duration || "7_days") === mode;
                          return <TouchableOpacity key={mode} onPress={() => setForm(f => ({ ...f,
                              custom_fields: { ...f.custom_fields, auction_duration: mode,
                                ...(mode === "custom_date" ? {} : { end_date: undefined }),
                                end_time: undefined } }))}
                              style={[s.subChip, active && s.subChipActive]} testID={`post-auction-duration-${mode}`} accessibilityRole="button">
                              <Text style={[s.subChipText, active && { color: palette.onPrimary }]}>{label}</Text>
                          </TouchableOpacity>;
                        })}
                    </View>
                    {cf.auction_duration === "custom_date" && <>
                        <AuctionEndDateField value={cf.end_date || ""} t={t} s={s} palette={palette}
                            error={errors.cf_end_date}
                            onChange={v => setForm(f => ({ ...f,
                              custom_fields: { ...f.custom_fields, end_date: v, end_time: undefined } }))} />
                    </>}
                    <View style={s.taxonomyRow}>
                        <View style={s.taxonomyCell}>
                            <Text style={s.taxonomyLabel}>{t("أقل زيادة")}</Text>
                            <TextInput value={String(cf.min_increment || "")} accessibilityLabel={t("أقل زيادة")}
                                onChangeText={v => applyTaxonomyPatch({ min_increment: toLatinDigits(v).replace(/[^0-9.]/g, "") })}
                                keyboardType="numeric" placeholderTextColor={palette.textMuted}
                                placeholder={auctionStart > 0 ? String(Math.max(1, Math.round(auctionStart * 0.01))) : ""}
                                style={s.input} testID="post-auction-min-increment" maxLength={2000} />
                            {auctionStart > 0 && <Text style={s.taxonomyHint}>{`${t("المقترح:")} ${Math.max(1, Math.round(auctionStart * 0.01)).toLocaleString()}`}</Text>}
                            {!!errors.cf_min_increment && <Text style={s.fieldError}>{errors.cf_min_increment}</Text>}
                        </View>
                        <View style={s.taxonomyCell} />
                    </View>
                    <View style={s.taxonomyRow}>
                        <View style={s.taxonomyCell}>
                            <Text style={s.taxonomyLabel}>{t("السعر الاحتياطي (سري)")}</Text>
                            <TextInput value={String(cf.reserve_price || "")} accessibilityLabel={t("السعر الاحتياطي (سري)")} onChangeText={v => updateCF("reserve_price", toLatinDigits(v).replace(/[^0-9.]/g, ""))} keyboardType="numeric" placeholderTextColor={palette.textMuted} style={s.input} maxLength={2000} />
                        </View>
                        <View style={s.taxonomyCell}>
                            <Text style={s.taxonomyLabel}>{t("اشتر الآن (Buy Now)")}</Text>
                            <TextInput value={String(cf.buy_now_price || "")} accessibilityLabel={t("اشتر الآن (Buy Now)")} onChangeText={v => updateCF("buy_now_price", toLatinDigits(v).replace(/[^0-9.]/g, ""))} keyboardType="numeric" placeholderTextColor={palette.textMuted} style={s.input} maxLength={2000} />
                        </View>
                    </View>
                    {auctionIncrement > 0 && auctionStart > 0 && auctionIncrement < auctionStart * 0.01 && <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><TriangleAlert size={16} color={palette.warning} /><Text style={s.taxonomyWarn}>{t("أقل زيادة منخفضة جداً (يفضّل 1% من سعر البداية أو أعلى)")}</Text></View>}
                    {auctionBuyNow > 0 && auctionStart > 0 && auctionBuyNow <= auctionStart && <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><TriangleAlert size={16} color={palette.warning} /><Text style={s.taxonomyWarn}>{t("سعر «اشتر الآن» يجب أن يكون أعلى من سعر البداية")}</Text></View>}
                </>}
            </TaxonomyFieldsMobile>}
            {qualityWarnings.length > 0 && <Text style={s.taxonomyWarn} testID="post-quality-warnings">
                {`${t("تنبيه جودة — حقول ناقصة من الإعلان الأصلي:")} ${qualityWarnings.join("، ")}`}
            </Text>}
            </View>}

            {wizardStep === 4 && <View {...section("title")}>
            <Field label={(form.category === "jobs" ? t("المسمى الوظيفي") : t("العنوان")) + " *"}>
                <TextInput ref={titleRef} value={form.title} accessibilityLabel={form.category === "jobs" ? t("المسمى الوظيفي") : t("العنوان")}
                    onChangeText={v => { setForm(f => ({ ...f, title: v,
                      custom_fields: f.category === "jobs"
                        ? { ...f.custom_fields, job_title: v } : f.custom_fields }));
                      onFieldErrors?.(er => (er.title ? { ...er, title: v.trim() && v.trim().length < 4 ? t("أدخل عنوانًا من 4 أحرف على الأقل") : undefined } : er)); }}
                    onBlur={() => onFieldBlur("title")}
                    placeholder={form.category === "jobs" ? t("مثال: مندوب مبيعات") : t("مثال: تويوتا كامري 2020 ممتازة")} placeholderTextColor={palette.textMuted}
                    maxLength={120} style={[s.input, errors.title && s.inputError]} testID="post-title-input"
                    returnKeyType="next" onSubmitEditing={() => descRef.current?.focus()} />
                {form.category !== "jobs" && !!titleSuggestion && titleSuggestion !== form.title && <TouchableOpacity
                    style={s.suggestChip} onPress={() => update("title", titleSuggestion)} testID="post-title-suggestion" accessibilityRole="button">
                    <Sparkles size={16} color={palette.primary} />
                    <Text style={s.suggestChipText}>{`${t("عنوان مقترح:")} ${titleSuggestion}`}</Text>
                </TouchableOpacity>}
                {catSuggestion && catSuggestion.category !== form.category && <TouchableOpacity
                    style={s.suggestChip} onPress={applyCatSuggestion} testID="post-category-suggestion" accessibilityRole="button">
                    <Sparkles size={16} color={palette.primary} />
                    <Text style={s.suggestChipText}>{`${t("التصنيف")}: ${(categories.find(c => c.key === catSuggestion.category)?.name_ar || categories.find(c => c.key === catSuggestion.category)?.name || catSuggestion.category)}${catSuggestion.confidence != null ? ` · ${pctOf(finiteOf(catSuggestion.confidence) * 100)}%` : ""}`}</Text>
                </TouchableOpacity>}
                {!!errors.title && <Text style={s.fieldError}>{errors.title}</Text>}
            </Field>
            </View>}

            {["jobs", "services"].includes(form.category) && !isAuction && wizardStep === 3 && (
              <Text style={s.formatHint} testID="post-adaptive-price-note">
                {form.category === "jobs"
                  ? t("الراتب يُدخل في مكوّن الراتب ضمن تفاصيل الوظيفة أعلاه")
                  : t("الأجر يُدخل في مكوّن التسعير ضمن تفاصيل الخدمة أعلاه")}
              </Text>
            )}
            {form.category !== "jobs" && form.category !== "services" && !isAuction && wizardStep === 3 && (
              <View {...section("price")}>
                <PriceSection form={form} setForm={setForm} country={country} error={errors.price} onFieldErrors={onFieldErrors} onAdvance={onAdvance} onFieldBlur={onFieldBlur} />
              </View>
            )}

            {!["jobs", "services", "auctions"].includes(form.category) && wizardStep === 3 && <>
            <TouchableOpacity testID="post-price-more-toggle"
                accessibilityState={{ expanded: priceMoreOpen || (form.listing_mode && form.listing_mode !== "standard") || !!form.min_offer_amount }}
                onPress={() => setPriceMoreOpen(v => !v)}
                style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 10 }} accessibilityRole="button">
                <ChevronDown size={20} color={palette.primary} />
                <Text style={[s.readinessText, { color: palette.primaryText }]}>
                    {`${t("خيارات إضافية")} — ${t("مقايضة / إيجار / حد أدنى للعروض")}`}
                </Text>
            </TouchableOpacity>
            {(priceMoreOpen || (form.listing_mode && form.listing_mode !== "standard") || !!form.min_offer_amount) && <>
            <AdjacentModeFieldMobile form={form} setForm={setForm} categories={categories} />
            <MinOfferFieldMobile form={form} setForm={setForm} />
            </>}
            </>}
            {/* Location: one summary, picker+pin in one panel on change. */}
            {wizardStep === 3 && <View {...section("location")}>
            <View style={s.summaryCard} testID="post-location-summary">
                <MapPin size={20} color={palette.primary} />
                <View style={{ flex: 1 }}>
                    <Text style={s.summaryLabel}>{t("الموقع")}</Text>
                    <Text style={s.summaryValue}>{locationLabel || t("اختر المدينة")}</Text>
                </View>
                <TouchableOpacity onPress={() => setLocationOpen(o => !o)} style={s.summaryChangeBtn} testID="post-change-location" accessibilityRole="button">
                    <Text style={s.summaryChangeText}>{locationLabel ? t("تغيير") : t("اختيار")}</Text>
                    <ChevronDown size={16} color={palette.primary} />
                </TouchableOpacity>
            </View>
            {!!errors.location && <Text style={s.fieldError}>{errors.location}</Text>}
            {locationOpen && <View style={s.expandPanel}>
                <LocationPicker cityFirst
                    onComplete={() => onAdvance("contact")}
                    country={country?.code || "SA"}
                    value={form.location || {}}
                    onChange={(next) => {
                        const ids = selectionIds(next);
                        const cityChanged = Boolean(ids.city_id) && ids.city_id !== form.city_id;
                        setForm(f => ({ ...f, location: next, city: ids.city, district: ids.district,
                            region_id: ids.region_id, city_id: ids.city_id,
                            district_id: ids.district_id, location_id: ids.location_id }));
                        if (cityChanged) {
                          onAdvance(nextPostingSection("location", { hasCity: true }), 600);
                        }
                    }}
                />
                <TouchableOpacity onPress={onUseLocation} style={[s.locBtn, form.lat && s.locBtnActive]} accessibilityRole="button">
                    <MapPin size={20} color={form.lat ? palette.success : palette.primaryText} />
                    <Text style={[s.locBtnText, form.lat && { color: palette.success }]}>
                        {form.lat ? t("تم تحديد الموقع") : t("استخدم موقعي الحالي")}
                    </Text>
                </TouchableOpacity>
                <ListingMap lat={form.lat} lng={form.lng} category={form.category}
                    countryCode={country?.code || "SA"} testID="post-pin-map"
                    onPinChange={({ lat, lng }) => setForm(f => ({ ...f, lat, lng }))} />
                <Text style={s.formatHint}>{t("الدبوس الدقيق اختياري؛ المدينة تكفي للنشر")}</Text>
                {!!form.lat && !!form.lng && <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <Text style={s.formatHint} testID="post-pin-coords">
                        {`${clampOf(form.lat, -90, 90).toFixed(5)}, ${clampOf(form.lng, -180, 180).toFixed(5)}`}
                    </Text>
                    <TouchableOpacity onPress={() => setForm(f => ({ ...f, lat: null, lng: null }))}
                        testID="post-pin-clear" accessibilityRole="button">
                        <Text style={[s.formatHint, { color: palette.danger }]}>{t("مسح الدبوس")}</Text>
                    </TouchableOpacity>
                </View>}
            </View>}
            </View>}

            {wizardStep === 4 && <View {...section("description")}>
            <Field label={t("الوصف") + " (" + t("اختياري") + ")"}>
                <TouchableOpacity onPress={generateDescription} testID="post-generate-description"
                    style={[s.suggestChip, { alignSelf: "flex-start", marginBottom: 8 }]} accessibilityRole="button">
                    <Sparkles size={16} color={palette.primary} />
                    <Text style={s.suggestChipText}>{t("توليد الوصف من المواصفات")}</Text>
                </TouchableOpacity>
                <TextInput ref={descRef} value={form.description} onBlur={() => onFieldBlur("description")} onChangeText={v => { update("description", v); onFieldErrors?.(er => ({ ...er, description: undefined })); }}
                    placeholder={t("ملاحظات البائع (اختياري) — المواصفات تُولّد من الحقول أعلاه")} accessibilityLabel={t("الوصف")} placeholderTextColor={palette.textMuted}
                    style={[s.input, { height: 110, textAlignVertical: "top" }, errors.description && s.inputError]}
                    multiline maxLength={4000} testID="post-description-input" />
                {!!errors.description && <Text style={s.fieldError}>{errors.description}</Text>}
            </Field>
            </View>}

            {/* Required disclosure stays visible; only optional
                extras (3D, quality, identifier, risk) fold away. */}
            {wizardStep === 5 && <DuplicateWarningPanelMobile countryCode={country?.code} draft={{
                title: form.title || "",
                price: form.price && Number.isFinite(Number(form.price)) ? Number(form.price) : null,
                category: form.category || "",
                subcategory: form.subcategory || undefined,
                city: form.city || undefined,
                ...(editId ? { listing_id: editId } : {}),
            }} />}
            {wizardStep === 4 && (disclosureRequired(form.category, form.subcategory,
                form.custom_fields?.post_type || form.post_type)
                || form.defects_declaration?.status) && (
                <View onLayout={(e) => onSectionLayout?.(
                    "disclosure", e.nativeEvent.layout.y)}>
                <DisclosureFieldMobile category={form.category}
                    declaration={form.defects_declaration}
                    error={errors.disclosure}
                    onChange={(d) => setForm(f => ({
                        ...f, defects_declaration: d }))} />
                </View>
            )}
            {/* Contact: summary from last choice/account, edit on demand. */}
            {wizardStep === 5 && <View {...section("contact")}>
            <View style={s.summaryCard} testID="post-contact-summary">
                <Phone size={20} color={palette.primary} />
                <View style={{ flex: 1 }}>
                    <Text style={s.summaryLabel}>{t("التواصل")}</Text>
                    <Text style={s.summaryValue}>{contactLabel}</Text>
                </View>
                <TouchableOpacity onPress={() => setContactOpen(o => !o)} style={s.summaryChangeBtn} testID="post-change-contact" accessibilityRole="button">
                    <Text style={s.summaryChangeText}>{t("تغيير")}</Text>
                    <ChevronDown size={16} color={palette.primary} />
                </TouchableOpacity>
            </View>
            {!!errors.contact && <Text style={s.fieldError}>{errors.contact}</Text>}
            {contactOpen && <View style={s.expandPanel}>
            <TouchableOpacity onPress={() => update("show_phone", !form.show_phone)} style={s.toggle} testID="post-show-phone-toggle" accessibilityRole="button">
                <View style={[s.toggleBox, form.show_phone && s.toggleBoxActive]}>{form.show_phone && <Check size={16} color={palette.onPrimary} />}</View>
                <Text style={s.toggleText}>{t("عرض رقم جوالي للمشترين")}</Text>
            </TouchableOpacity>
            {form.show_phone ? <View style={s.phoneBlock}>
                <Text style={s.phoneBlockTitle}>{t("ما هو الرقم الذي يصل إليه المشتري؟")}</Text>
                <TouchableOpacity
                    onPress={() => user?.phone_verified ? update("phone_source", "account") : setErr(t("وثّق رقم هاتفك أولاً أو اختر رقمًا مخصصًا"))}
                    style={[s.radioRow, form.phone_source === "account" && user?.phone_verified && s.radioRowActive, !user?.phone_verified && { opacity: 0.55 }]}
                    testID="post-phone-source-account" accessibilityRole="button">
                    <View style={[s.radioDot, form.phone_source === "account" && s.radioDotActive]}>
                        {form.phone_source === "account" && <View style={s.radioInner} />}
                    </View>
                    <View style={{ flex: 1 }}>
                        <Text style={s.radioLabel}>{t("استخدام رقمي المسجل في الحساب")}</Text>
                        <Text style={s.radioSub} numberOfLines={1}>{user?.phone_verified ? (user?.phone_full || user?.phone || "") : t("يلزم توثيق رقم الحساب أولاً")}</Text>
                    </View>
                </TouchableOpacity>
                <TouchableOpacity
                    onPress={() => update("phone_source", "custom")}
                    style={[s.radioRow, form.phone_source === "custom" && s.radioRowActive]}
                    testID="post-phone-source-custom" accessibilityRole="button">
                    <View style={[s.radioDot, form.phone_source === "custom" && s.radioDotActive]}>
                        {form.phone_source === "custom" && <View style={s.radioInner} />}
                    </View>
                    <Text style={s.radioLabel}>{t("إضافة رقم آخر مخصص لهذا الإعلان")}</Text>
                </TouchableOpacity>
                {form.phone_source === "custom" ? <View style={s.customPhoneWrap}>
                    <Text style={s.phoneBlockTitle} testID="post-custom-phone-dial">
                      {DIAL_CODES[form.custom_phone_country || country?.code] || ""}
                    </Text>
                    <TextInput
                        value={form.custom_phone}
                        onChangeText={v => update("custom_phone", toLatinDigits(v).replace(/[^\d+]/g, "").slice(0, 16))}
                        placeholder={t("مثال: 5xxxxxxxx (بدون كود الدولة)")} accessibilityLabel={t("إضافة رقم آخر مخصص لهذا الإعلان")}
                        placeholderTextColor={palette.textMuted}
                        keyboardType="phone-pad"
                        style={s.customPhoneInput}
                        testID="post-custom-phone-input" maxLength={16} />
                </View> : null}
            </View> : null}
            </View>}
            </View>}

            {wizardStep === 5 && <><TouchableOpacity testID="post-readiness-more-toggle"
                accessibilityState={{ expanded: readinessMoreOpen }}
                onPress={() => setReadinessMoreOpen(v => !v)}
                style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 10 }} accessibilityRole="button">
                <ChevronDown size={20} color={palette.primary} />
                <Text style={[s.readinessText, { color: palette.primaryText }]}>
                    {t("خيارات إضافية")}
                </Text>
            </TouchableOpacity>
            {readinessMoreOpen && <>
            <Field label={t("نموذج 3D")}>
                <TouchableOpacity onPress={onPickModel3D} style={[s.imgBtn, { borderColor: palette.primary, borderWidth: 1.5 }]} testID="post-pick-model-3d-btn" accessibilityRole="button">
                    <Text style={[s.imgBtnText, { color: palette.primaryText }]}>{cf.model_3d_url ? t("استبدال نموذج 3D") : t("رفع ملف GLB")}</Text>
                </TouchableOpacity>
                {!!cf.model_3d_url && <TouchableOpacity onPress={() => updateCF("model_3d_url", "")} style={[s.imgBtn, { borderColor: palette.danger, borderWidth: 1.5, marginTop: 8 }]} testID="post-remove-model-3d-btn" accessibilityRole="button">
                    <Text style={[s.imgBtnText, { color: palette.danger }]}>{t("إزالة نموذج 3D")}</Text>
                </TouchableOpacity>}
                {uploadingModel && <ActivityIndicator color={palette.primaryText} style={{ marginTop: 8 }} />}
                <Text style={{ color: palette.textMuted, fontSize: 12, marginTop: 6 }}>{t("يمكن إنشاء الملف خارجيًا من الصور أو الفيديو ثم رفعه هنا")}</Text>
            </Field>
            <QualityScorePanelMobile countryCode={country?.code} draft={{
                title: form.title || "",
                description: form.description || "",
                price: form.price && Number.isFinite(Number(form.price)) ? Number(form.price) : null,
                category: form.category || "",
                subcategory: form.subcategory || undefined,
                custom_fields: form.custom_fields || {},
                images: (form.images || []).filter(u => typeof u === "string"),
                city: form.city || undefined,
                district: form.district || undefined,
                region_id: form.region_id || undefined,
                city_id: form.city_id || undefined,
                district_id: form.district_id || undefined,
                location_id: form.location_id || undefined,
                post_type: form.custom_fields?.post_type || undefined,
            }} />
            {!!identifierKindFor(form.category) && (
                <IdentifierFieldMobile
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
            )}
            {/* Batch 4: pre-publish trust check; advisory, high
                risk = manual review, never a ban. */}
            <RiskPreviewMobile countryCode={country?.code} draft={{
                title: form.title || "",
                description: form.description || "",
                price: form.price && Number.isFinite(Number(form.price)) ? Number(form.price) : null,
                category: form.category || "",
                subcategory: form.subcategory || undefined,
                city: form.city || undefined,
                images: (form.images || []).filter(u => typeof u === "string"),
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
            </>}
            </>}
        </>;
}

function AuctionEndDateField({ value, onChange, t, s, palette, error }) {
  const [open, setOpen] = useState(false);
  const parsed = value ? new Date(String(value).replace(" ", "T")) : null;
  const valid = parsed && !Number.isNaN(parsed.getTime());
  const shown = valid
    ? `${parsed.toLocaleDateString()} ${parsed.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
    : "";
  return <>
    <TouchableOpacity accessibilityRole="button" testID="post-auction-custom-end"
        accessibilityLabel={`${t("تاريخ مخصص")}: ${shown || t("اختر التاريخ")}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(true)}
        style={[s.input, { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
          error && s.inputError]}>
      <Text style={{ color: shown ? palette.text : palette.textMuted, fontSize: 14 }}>
        {shown || t("اختر التاريخ")}
      </Text>
      <ChevronDown size={20} color={palette.textMuted} />
    </TouchableOpacity>
    {!!error && <Text style={s.fieldError}>{error}</Text>}
    {open ? (
      <DateTimePicker value={valid ? parsed : new Date(Date.now() + 86400000)}
        mode="datetime" minimumDate={new Date()}
        display={Platform.OS === "ios" ? "spinner" : "default"}
        onChange={(event, date) => {
          if (Platform.OS !== "ios") setOpen(false);
          if (event?.type === "dismissed") { setOpen(false); return; }
          if (date) {
            const pad = (n) => String(n).padStart(2, "0");
            onChange(`${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`);
          }
        }} />
    ) : null}
    {open && Platform.OS === "ios" ? (
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تم")}
        onPress={() => setOpen(false)} style={[s.subChip, { alignSelf: "flex-start", marginTop: 8 }]}>
        <Text style={s.subChipText}>{t("تم")}</Text>
      </TouchableOpacity>
    ) : null}
  </>;
}

function PriceSection({ form, setForm, country, error, onFieldErrors, onAdvance = () => {}, onFieldBlur = () => {} }) {
  const palette = paletteOf(recOf(useThemeMode()).palette); const s = makeStyles(palette);
  const t = tOf(recOf(useI18n()).t);
  const mode = priceModeOf(form);
  const labels = {
    fixed: t("سعر ثابت"),
    negotiable: t("قابل للتفاوض"),
    on_request: t("السعر عند التواصل"),
    free: t("مجاني"),
  };
  const setMode = (next) => { onAdvance(nextPostingSection("price_mode", { mode: next })); setForm(f => ({
    ...f,
    giveaway: next === "free" ? (f.giveaway || { kind: "giveaway", condition: "good", pickup_only: true, no_resale_pledge: false }) : f.giveaway,
    price: next === "free" ? "0" : next === "on_request" ? "" : f.price,
    custom_fields: { ...f.custom_fields, price_mode: next },
  })); };
  const cf = form.custom_fields || {};
  const label = form.category === "equipment" && (cf.deal_type === "rent" || cf.deal_type === "both")
    ? t("سعر الإيجار") : t("السعر");
  return <Field label={`${label} (${country?.currency_code || form.currency || ""})`}>
    <View style={s.chipWrap}>
      {allowedPriceModes(form.category).map(m => {
        const active = mode === m;
        return <TouchableOpacity key={m} onPress={() => setMode(m)}
            style={[s.subChip, active && s.subChipActive]} testID={`post-price-mode-${m}`} accessibilityRole="button">
          <Text style={[s.subChipText, active && { color: palette.onPrimary }]}>{labels[m]}</Text>
        </TouchableOpacity>;
      })}
    </View>
    {(mode === "fixed" || mode === "negotiable") && <>
      <View style={[s.priceWrap, { marginTop: 10 }]}>
        <TextInput value={form.price} onChangeText={v => { const clean = toLatinDigits(v).replace(/[^0-9.]/g, ""); setForm(f => ({ ...f, price: clean })); onFieldErrors?.(er => (er.price ? { ...er, price: clean && !(Number(clean) > 0) ? t("أدخل سعرًا صحيحًا أكبر من صفر") : undefined } : er)); }}
            onBlur={() => onFieldBlur("price")}
            placeholder={t("أدخل السعر")} accessibilityLabel={t("أدخل السعر")} placeholderTextColor={palette.textMuted}
            style={[s.input, { flex: 1 }, error && s.inputError]}
            keyboardType="numeric" testID="post-price-input" maxLength={2000} />
      </View>
      <MarketPriceHint form={form} country={country}
          onPick={v => setForm(f => ({ ...f, price: String(v) }))} />
    </>}
    {mode === "on_request" && <Text style={s.formatHint}>{t("سيظهر للمشترين أن السعر عند التواصل")}</Text>}
    {mode === "free" && <View testID="giveaway-box">
      <Text style={s.formatHint}>{t("عطاء بسعر صفر مقصود — سيظهر في القسم المجاني")}</Text>
      <View style={s.chipWrap}>
        {[["giveaway", t("عطاء مجاني")], ["reuse", t("إعادة استخدام")], ["donation", t("تبرع")]].map(([k, label]) => (
          <TouchableOpacity key={k} testID={`giveaway-kind-${k}`} accessibilityRole="button"
            onPress={() => setForm(f => ({ ...f, giveaway: { kind: "giveaway", condition: "good", pickup_only: true, no_resale_pledge: false, ...(f.giveaway || {}), kind: k } }))}
            style={[s.subChip, (form.giveaway?.kind || "giveaway") === k && s.subChipActive]}>
            <Text style={[s.subChipText, (form.giveaway?.kind || "giveaway") === k && { color: palette.onPrimary }]}>{label}</Text>
          </TouchableOpacity>))}
      </View>
      <View style={s.chipWrap}>
        {[["new", t("جديد")], ["like_new", t("كالجديد")], ["good", t("حالة جيدة")], ["used", t("مستعمل")], ["needs_repair", t("يحتاج إصلاحًا")]].map(([k, label]) => (
          <TouchableOpacity key={k} testID={`giveaway-condition-${k}`} accessibilityRole="button"
            onPress={() => setForm(f => ({ ...f, giveaway: { kind: "giveaway", condition: "good", pickup_only: true, no_resale_pledge: false, ...(f.giveaway || {}), condition: k } }))}
            style={[s.subChip, (form.giveaway?.condition || "good") === k && s.subChipActive]}>
            <Text style={[s.subChipText, (form.giveaway?.condition || "good") === k && { color: palette.onPrimary }]}>{label}</Text>
          </TouchableOpacity>))}
      </View>
      <TouchableOpacity testID="giveaway-pledge" accessibilityRole="checkbox"
        accessibilityState={{ checked: Boolean(form.giveaway?.no_resale_pledge) }}
        onPress={() => setForm(f => ({ ...f, giveaway: { kind: "giveaway", condition: "good", pickup_only: true, ...(f.giveaway || {}), no_resale_pledge: !f.giveaway?.no_resale_pledge } }))}
        style={{ minHeight: 48, justifyContent: "center" }}>
        <Text style={s.formatHint}>
          {form.giveaway?.no_resale_pledge ? "[x] " : "[ ] "}
          {t("أتعهد أن هذا عطاء مجاني كليًا بلا أي مقابل، وأن المستلم لن يعيد بيعه")}
        </Text>
      </TouchableOpacity>
    </View>}
    {!!error && <Text style={s.fieldError}>{error}</Text>}
  </Field>;
}

function PreviewModal({ visible, onClose, form, cat, user }) {
  const palette = paletteOf(recOf(useThemeMode()).palette); const s = makeStyles(palette);
  const t = tOf(recOf(useI18n()).t);
  const sub = cat?.subcategories?.find(x => x.key === form.subcategory);
  const mode = priceModeOf(form);
  const cf = form.custom_fields || {};
  const priceLabel = form.category === "jobs"
    ? (cf.salary_min || cf.salary_max
      ? `${cf.salary_min || ""} – ${cf.salary_max || ""} ${form.currency}`
      : t("الراتب عند التواصل"))
    : form.category === "services"
    ? (cf.rate ? `${Number(cf.rate).toLocaleString()} ${form.currency}` : t("الأجر عند التواصل"))
    : mode === "free" ? t("مجاني")
    : mode === "on_request" ? t("السعر عند التواصل")
    : form.price ? `${Number(form.price).toLocaleString()} ${form.currency}${mode === "negotiable" ? ` · ${t("قابل للتفاوض")}` : ""}`
    : t("السعر مطلوب");
  const locationLabel = selectionPathLabel(form.location) ||
    [form.region, form.city, form.district].filter(Boolean).join(" › ");
  const specs = (cat?.fields || [])
    .filter(f => f.prominence === "primary")
    .map(f => {
      const raw = form.custom_fields?.[f.key];
      if (raw === undefined || raw === null || raw === "") return null;
      const opt = (f.options_detail || []).find(o => String(o.key) === String(raw));
      return { key: f.key, label: f.label || f.label_ar || f.key, value: opt?.label || String(raw) };
    }).filter(Boolean).slice(0, 10);
  return <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
    <View style={s.modalBg}>
      <Pressable accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={onClose} style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} />
      <View style={[s.modalSheet, { maxHeight: "88%" }]}>
        <Text style={s.modalTitle}>{t("معاينة الإعلان")}</Text>
        <ScrollView>
          {!!form.images?.[0] && <Image source={{ uri: form.images[0] }} style={s.previewImage} />}
          <Text style={s.previewTitle}>{form.title || t("بدون عنوان")}</Text>
          <Text style={s.previewPrice}>{priceLabel}</Text>
          <Text style={s.previewMeta}>{[cat?.name || cat?.name_ar, sub?.name || sub?.name_ar, locationLabel].filter(Boolean).join(" · ")}</Text>
          {!!form.description && <Text style={s.previewDesc}>{form.description}</Text>}
          {specs.map(spec => <View key={spec.key} style={s.previewSpecRow}>
            <Text style={s.previewSpecLabel}>{spec.label}</Text>
            <Text style={s.previewSpecValue}>{spec.value}</Text>
          </View>)}
          <Text style={s.previewMeta}>{form.show_phone
            ? `${t("التواصل")}: ${form.phone_source === "custom" ? form.custom_phone : (user?.phone_full || user?.phone || "")}`
            : t("رقم الهاتف مخفي")}</Text>
        </ScrollView>
        <TouchableOpacity onPress={onClose} style={s.modalCloseBtn} testID="post-preview-close" accessibilityRole="button">
          <Text style={s.modalCloseText}>{t("إغلاق")}</Text>
        </TouchableOpacity>
      </View>
    </View>
  </Modal>;
}

// =============== Video Preview (uses expo-video) ===============
function VideoPreview({
  url,
  onRemove,
  testID
}) {
  const palette = paletteOf(recOf(useThemeMode()).palette); const s = makeStyles(palette);
  const t = tOf(recOf(useI18n()).t);
  const player = useVideoPlayer(url, p => {
    if (p) {
      p.loop = true;
      p.muted = true;
    }
  });
  return <View style={s.videoPreviewWrap} testID={testID}>
            <VideoView player={player} style={s.videoPreview} contentFit="cover" nativeControls allowsFullscreen={false} allowsPictureInPicture={false} />
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إزالة الفيديو")} onPress={onRemove} style={s.videoRemoveBtn} hitSlop={8} testID={`${testID}-remove`}>
                <X size={16} color={palette.onPrimary} />
            </TouchableOpacity>
            <View style={s.videoBadge}>
                <Play size={16} color={palette.onPrimary} fill={palette.onPrimary} />
                <Text style={s.videoBadgeText}>VIDEO</Text>
            </View>
        </View>;
}

// =============== Reusable Field wrapper ===============
function Field({
  label,
  children
}) {
  const palette = paletteOf(recOf(useThemeMode()).palette); const s = makeStyles(palette);
  return <View style={{
    marginBottom: 14
  }}>
            {!!label && <Text style={s.fieldLabel}>{label}</Text>}
            {children}
        </View>;
}

// =============== Market Price Hint ===============
// Calls POST /listings/suggest-price when category / brand / model change
// and shows a tappable price-range chip so the seller can adopt the median.
function MarketPriceHint({ form, country, onPick }) {
  const palette = paletteOf(recOf(useThemeMode()).palette); const s = makeStyles(palette);
  const t = tOf(recOf(useI18n()).t);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  // Debounced fetch keyed on category + key identifying fields.
  const cf = form.custom_fields || {};
  const key = JSON.stringify({
    cat: form.category,
    sub: form.subcategory,
    brand: cf.phone_brand || cf.car_brand || cf.brand || cf.make,
    model: cf.phone_model || cf.car_model || cf.model,
    year: cf.year,
    cond: cf.condition,
    country: country?.code,
  });
  useEffect(() => {
    if (!form.category) return;
    let cancelled = false;
    const tid = setTimeout(async () => {
      setLoading(true);
      try {
        const { data: out } = await api.post("/listings/suggest-price", {
          category: form.category,
          subcategory: form.subcategory || null,
          custom_fields: cf,
          country_code: country?.code || "SA",
          title: form.title || null,
        });
        if (!cancelled) setData(out);
      } catch (_) {
        if (!cancelled) setData(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 600);
    return () => { cancelled = true; clearTimeout(tid); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (loading) {
    return <View style={s.mpRow}><ActivityIndicator size="small" color={palette.primary} /><Text style={s.mpHint}>{t("جاري حساب متوسط السوق...")}</Text></View>;
  }
  if (!data || !data.suggested) {
    return data && data.confidence === "none"
      ? <Text style={s.mpHint}>{t("لا توجد إعلانات مشابهة كافية بعد")}</Text>
      : null;
  }
  const fmt = (n) => Number(n).toLocaleString();
  // Backend confidence: high|medium|low|very_low (none handled above).
  // Unknown values degrade to the low label, never render raw.
  const confLabel = data.confidence === "high" ? t("ثقة عالية")
    : data.confidence === "medium" ? t("ثقة متوسطة")
    : t("ثقة منخفضة");
  const confStyle = data.confidence === "high" ? s.mpConfHigh
    : data.confidence === "medium" ? s.mpConfMid
    : s.mpConfLow;
  return <View style={s.mpBox} testID="market-price-hint">
            <View style={s.mpHeaderRow}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}><TrendingUp size={18} color={palette.primary} /><Text style={s.mpTitle}>{t("متوسط السوق")}</Text></View>
                <Text style={[s.mpConf, confStyle]}>{confLabel}</Text>
            </View>
            <View style={s.mpRangeRow}>
                <View style={s.mpCell}><Text style={s.mpCellLabel}>{t("منخفض")}</Text><Text style={s.mpCellVal}>{fmt(data.p25)}</Text></View>
                <TouchableOpacity onPress={() => onPick(data.median)} style={s.mpCellMid} testID="market-price-pick-median" accessibilityRole="button">
                    <Text style={s.mpCellLabel}>{t("الوسيط (اضغط للاستخدام)")}</Text>
                    <Text style={s.mpCellMidVal}>{fmt(data.median)}</Text>
                </TouchableOpacity>
                <View style={s.mpCell}><Text style={s.mpCellLabel}>{t("مرتفع")}</Text><Text style={s.mpCellVal}>{fmt(data.p75)}</Text></View>
            </View>
            <Text style={s.mpFooter}>{`${t("بناءً على")} ${data.sample_size || 0} ${t("إعلانًا مشابهًا")} · ${data.currency_code || data.currency || ""} — ${t("لن يتغير سعرك إلا إذا ضغطت الوسيط")}`}</Text>
        </View>;
}

const makeStyles = (palette) => StyleSheet.create({
  guestWrap: {
    flex: 1,
    backgroundColor: palette.bg,
    alignItems: "center",
    justifyContent: "center",
    gap: 14
  },
  guestTitle: {
    fontSize: 16,
    color: palette.textMuted
  },
  guestBtn: { minHeight: 44, justifyContent: "center",
    backgroundColor: palette.primary,
    paddingHorizontal: 24,
    paddingVertical: 10,
    borderRadius: 999
  },
  guestBtnText: {
    color: palette.onPrimary,
    fontWeight: "800",
    fontSize: 14
  },
  // Header
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingBottom: 10,
    backgroundColor: palette.surface,
    borderBottomWidth: 1,
    borderColor: palette.border,
    gap: 8
  },
  headBtn: {
    minWidth: 44,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    padding: 6
  },
  headTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: "900",
    color: palette.text
  },
  stepDots: {
    flexDirection: "row",
    gap: 4
  },
  stepDot: {
    width: 18,
    height: 4,
    borderRadius: 999,
    backgroundColor: palette.border
  },
  stepDotActive: {
    backgroundColor: palette.primary
  },
  // AI cta
  aiCta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
    borderRadius: 18,
    overflow: "hidden"
  },
  aiIcon: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: palette.surfaceElevated,
    alignItems: "center",
    justifyContent: "center"
  },
  aiTitle: {
    color: palette.onPrimary,
    fontWeight: "900",
    fontSize: 16
  },
  aiSub: {
    color: palette.onMedia,
    fontSize: 12,
    marginTop: 2
  },
  divider: {
    flex: 1,
    height: 1,
    backgroundColor: palette.border
  },
  dividerText: {
    fontSize: 12,
    color: palette.textMuted,
    paddingHorizontal: 10,
    fontWeight: "700"
  },
  catGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8
  },
  catCard: {
    width: "31.5%",
    minHeight: 96,
    backgroundColor: palette.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: palette.border,
    alignItems: "center",
    justifyContent: "center",
    padding: 12,
    gap: 8
  },
  catIcon: {
    width: 50,
    height: 50,
    borderRadius: 14,
    backgroundColor: palette.primaryTintBg,
    alignItems: "center",
    justifyContent: "center"
  },
  catName: {
    fontSize: 14,
    fontWeight: "800",
    color: palette.text,
    textAlign: "center"
  },
  // Entry cards (new layout: 1 big + 2 rows of 2)
  primaryEntryCard: {
    position: "relative",
    overflow: "hidden",
    borderRadius: 22,
    borderWidth: 1.5,
    borderColor: palette.primaryTintBg,
    paddingVertical: 18,
    paddingHorizontal: 16,
    marginTop: 14,
    marginBottom: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 14
  },
  primaryEntryIcon: {
    width: 54,
    height: 54,
    borderRadius: 18,
    backgroundColor: palette.surface,
    alignItems: "center",
    justifyContent: "center"
  },
  primaryEntryLabel: {
    fontSize: 16,
    fontWeight: "900",
    color: palette.primaryText
  },
  primaryEntrySub: {
    fontSize: 12,
    color: palette.textMuted,
    marginTop: 3,
    fontWeight: "600"
  },
  primaryEntryChev: {
    fontSize: 28,
    color: palette.primaryText,
    fontWeight: "900",
    marginStart: 6
  },
  entryRow: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 10
  },
  entryGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginTop: 16,
    gap: 10
  },
  entryCard: {
    flex: 1,
    aspectRatio: 1.1,
    borderRadius: 18,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: palette.border,
    alignItems: "center",
    justifyContent: "center",
    padding: 12,
    gap: 4
  },
  entryLabel: {
    fontSize: 14,
    fontWeight: "900",
    marginTop: 4
  },
  entrySub: {
    fontSize: 12,
    color: palette.textMuted,
    fontWeight: "600"
  },
  // Story/Auction banner
  storyBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    backgroundColor: palette.surfaceElevated,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: palette.primary,
    marginBottom: 14
  },
  storyBannerIcon: {
    fontSize: 26
  },
  storyBannerText: {
    fontSize: 14,
    fontWeight: "900",
    color: palette.text
  },
  storyBannerSub: {
    fontSize: 12,
    color: palette.textMuted,
    marginTop: 2
  },
  // Step 2
  catChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    backgroundColor: palette.primaryTintBg,
    borderColor: palette.primary,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    marginBottom: 14
  },
  catChipText: {
    color: palette.primaryText,
    fontSize: 12,
    fontWeight: "800"
  },
  fieldLabel: {
    fontSize: 14,
    fontWeight: "800",
    color: palette.text,
    marginBottom: 6
  },
  input: {
    backgroundColor: palette.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: palette.border,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: palette.text,
    minHeight: 52,
    justifyContent: "center"
  },
  inputText: {
    fontSize: 16,
    color: palette.text,
    fontWeight: "600"
  },
  inputPh: {
    fontSize: 16,
    color: palette.textMuted
  },
  priceWrap: {
    position: "relative"
  },
  currencyBadge: {
    position: "absolute",
    end: 12,
    top: 13,
    color: palette.primaryText,
    fontWeight: "800",
    fontSize: 12
  },
  imgBtn: {
    flex: 1,
    minHeight: 72,
    backgroundColor: palette.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: palette.border,
    padding: 14,
    alignItems: "center",
    justifyContent: "center",
    gap: 6
  },
  imgBtnText: {
    fontSize: 12,
    fontWeight: "800",
    color: palette.text
  },
  thumbWrap: {
    position: "relative",
    marginEnd: 8
  },
  thumb: {
    width: 80,
    height: 80,
    borderRadius: 12
  },
  thumbX: {
    position: "absolute",
    top: -4,
    end: -4,
    width: 22,
    height: 22,
    borderRadius: 999,
    backgroundColor: palette.danger,
    alignItems: "center",
    justifyContent: "center"
  },
  mainImgTag: {
    position: "absolute",
    bottom: 2,
    start: 2,
    backgroundColor: palette.accent,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6
  },
  mainImgText: {
    fontSize: 12,
    fontWeight: "900",
    color: palette.secondary
  },
  // Video preview
  videoPreviewWrap: {
    marginTop: 10,
    position: "relative",
    borderRadius: 18,
    overflow: "hidden",
    backgroundColor: palette.brandBlack,
    aspectRatio: 16 / 9
  },
  videoPreview: {
    width: "100%",
    height: "100%"
  },
  videoRemoveBtn: {
    position: "absolute",
    top: 6,
    end: 6,
    width: 28,
    height: 28,
    borderRadius: 999,
    backgroundColor: palette.danger,
    alignItems: "center",
    justifyContent: "center"
  },
  videoBadge: {
    position: "absolute",
    top: 6,
    start: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: palette.mediaOverlay,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6
  },
  videoBadgeText: {
    color: palette.onPrimary,
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 0.5
  },
  locBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: palette.surface,
    padding: 14,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: palette.border,
    marginTop: 4
  },
  locBtnActive: {
    borderColor: palette.success,
    backgroundColor: palette.surfaceElevated
  },
  locBtnText: {
    fontSize: 14,
    fontWeight: "800",
    color: palette.text
  },
  toggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 14
  },
  toggleBox: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: palette.border,
    alignItems: "center",
    justifyContent: "center"
  },
  toggleBoxActive: {
    backgroundColor: palette.primary,
    borderColor: palette.primary
  },
  toggleText: {
    fontSize: 14,
    color: palette.text,
    fontWeight: "700"
  },
  // Phone source block (Phase 2)
  phoneBlock: {
    marginTop: 10,
    padding: 10,
    backgroundColor: palette.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: palette.border,
    gap: 8
  },
  phoneBlockTitle: {
    fontSize: 14,
    color: palette.textMuted,
    fontWeight: "800",
    marginBottom: 2
  },
  radioRow: { minHeight: 44, justifyContent: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 10,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: palette.border,
    backgroundColor: palette.bg
  },
  radioRowActive: {
    borderColor: palette.primary,
    backgroundColor: palette.primaryTintBg
  },
  radioDot: {
    width: 20,
    height: 20,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: palette.border,
    alignItems: "center",
    justifyContent: "center"
  },
  radioDotActive: {
    borderColor: palette.primary
  },
  radioInner: {
    width: 10,
    height: 10,
    borderRadius: 999,
    backgroundColor: palette.primary
  },
  radioLabel: {
    fontSize: 14,
    color: palette.text,
    fontWeight: "700"
  },
  radioSub: {
    fontSize: 14,
    color: palette.textMuted,
    fontWeight: "600",
    marginTop: 1
  },
  customPhoneWrap: {
    marginTop: 4
  },
  customPhoneInput: {
    backgroundColor: palette.bg,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: palette.text,
    textAlign: "auto"
  },
  // Market price hint
  mpBox: {
    marginTop: 8,
    padding: 10,
    backgroundColor: palette.surfaceCard,
    borderRadius: 16,
    gap: 8
  },
  mpRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 6
  },
  mpHint: {
    fontSize: 12,
    color: palette.textMuted,
    fontWeight: "700"
  },
  mpHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  mpTitle: {
    fontSize: 14,
    fontWeight: "900",
    color: palette.text
  },
  mpConf: {
    fontSize: 12,
    fontWeight: "800",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999
  },
  mpConfHigh: {
    backgroundColor: palette.surfaceElevated,
    color: palette.success
  },
  mpConfMid: {
    backgroundColor: palette.primaryTintBg,
    color: palette.primaryText
  },
  mpConfLow: {
    backgroundColor: palette.primaryTintBg,
    color: palette.warning
  },
  mpRangeRow: {
    flexDirection: "row",
    gap: 6
  },
  mpCell: {
    flex: 1,
    padding: 8,
    backgroundColor: palette.surface,
    borderRadius: 12,
    alignItems: "center"
  },
  mpCellMid: {
    flex: 1.3,
    padding: 8,
    backgroundColor: palette.primary,
    borderRadius: 12,
    alignItems: "center"
  },
  mpCellLabel: {
    fontSize: 12,
    color: palette.textMuted,
    fontWeight: "800"
  },
  mpCellVal: {
    fontSize: 14,
    fontWeight: "900",
    color: palette.text,
    marginTop: 2
  },
  mpCellMidVal: {
    fontSize: 14,
    fontWeight: "900",
    color: palette.onPrimary,
    marginTop: 2
  },
  mpFooter: {
    fontSize: 12,
    color: palette.textMuted,
    textAlign: "auto"
  },
  // Bottom bar
  bottomBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: palette.surface,
    borderTopWidth: 1,
    borderColor: palette.border,
    padding: 12
  },
  errText: {
    color: palette.danger,
    fontSize: 12,
    marginBottom: 8,
    textAlign: "center"
  },
  submitBtn: {
    height: 56,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 8,
    overflow: "hidden"
  },
  submitText: {
    color: palette.onPrimary,
    fontWeight: "900",
    fontSize: 16
  },
  // Modal
  modalBg: {
    flex: 1,
    backgroundColor: palette.mediaOverlay,
    justifyContent: "flex-end"
  },
  modalSheet: {
    backgroundColor: palette.surface,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    padding: 16,
    maxHeight: "80%"
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: "900",
    color: palette.text,
    marginBottom: 10
  },
  searchPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: palette.surfaceElevated,
    borderRadius: 999,
    paddingHorizontal: 14,
    minHeight: 52,
    marginBottom: 10
  },
  searchInput: {
    flex: 1,
    color: palette.text,
    fontSize: 16,
    paddingVertical: 8
  },
  modalRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 52,
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderBottomWidth: 1,
    borderColor: palette.border
  },
  modalRowActive: {
    backgroundColor: palette.primaryTintBg
  },
  modalRowText: {
    fontSize: 14,
    color: palette.text
  },
  modalCloseBtn: {
    padding: 12,
    alignItems: "center",
    marginTop: 8
  },
  modalCloseText: {
    color: palette.textMuted,
    fontWeight: "700"
  },
  // Post-type selector (jobs/services) shown at the TOP of step 2.
  postTypeBox: {
    backgroundColor: palette.primaryTintBg,
    borderColor: palette.primaryTintBg,
    borderWidth: 1.2,
    borderRadius: 16,
    padding: 12,
    marginBottom: 14
  },
  taxonomyRow: { flexDirection: "row", gap: 8, marginBottom: 8 },
  taxonomyCell: { flex: 1 },
  taxonomyLabel: { fontSize: 14, color: palette.text, marginBottom: 6, fontWeight: "700" },
  taxonomyHint: { fontSize: 12, color: palette.textMuted, marginBottom: 8 },
  taxonomyHintOk: { fontSize: 12, color: palette.success, marginTop: 3 },
  taxonomyWarn: { fontSize: 12, color: palette.warning, fontWeight: "700", marginTop: 2 },
  postTypeTitle: {
    fontSize: 14,
    fontWeight: "900",
    color: palette.text,
    textAlign: "center",
    marginBottom: 10
  },
  postTypeRow: {
    flexDirection: "row",
    gap: 8
  },
  postTypeBtn: {
    flex: 1,
    borderRadius: 16,
    borderWidth: 1.4,
    borderColor: palette.border,
    backgroundColor: palette.surface,
    padding: 10,
    minHeight: 52,
    justifyContent: "center",
    alignItems: "center"
  },
  postTypeBtnActive: {
    backgroundColor: palette.primary,
    borderColor: palette.primary
  },
  postTypeBtnLabel: {
    fontSize: 14,
    fontWeight: "900",
    color: palette.text
  },
  postTypeBtnSub: {
    fontSize: 12,
    color: palette.textMuted,
    marginTop: 3,
    fontWeight: "600"
  },
  // Services Details Box — strict 2-column grid (matches phones cascade visual style).
  detailsBox: {
    backgroundColor: palette.surface,
    borderColor: palette.border,
    borderWidth: 1,
    borderRadius: 16,
    padding: 12,
    marginBottom: 14
  },
  detailsBoxTitle: {
    fontSize: 14,
    fontWeight: "900",
    color: palette.text,
    marginBottom: 10
  },
  svcRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 8
  },
  svcCell: {
    flex: 1
  },
  svcLabel: {
    fontSize: 12,
    color: palette.textMuted,
    marginBottom: 4,
    fontWeight: "700"
  },

  draftStatusText: { fontSize: 12, color: palette.textMuted, marginTop: 1 },
  stageQuestion: { fontSize: 20, fontWeight: "900", color: palette.text, marginTop: 18, marginBottom: 14 },
  sectionTitle: { fontSize: 16, fontWeight: "800", color: palette.text, marginTop: 20, marginBottom: 10 },
  draftBox: { backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: 16, padding: 12, marginBottom: 14 },
  draftRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, borderTopWidth: 1, borderTopColor: palette.border },
  draftTitle: { fontSize: 14, fontWeight: "700", color: palette.text },
  draftSub: { fontSize: 12, color: palette.textMuted, marginTop: 2 },
  draftResumeBtn: { flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: palette.primary, borderRadius: 999, paddingHorizontal: 12, minHeight: 48 },
  draftResumeText: { color: palette.onPrimary, fontSize: 12, fontWeight: "700" },
  draftDeleteBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  conflictBox: { backgroundColor: palette.primaryTintBg, borderWidth: 1, borderColor: palette.warning, borderRadius: 16, padding: 12, marginBottom: 14 },
  conflictTitle: { fontSize: 14, fontWeight: "700", color: palette.text },
  conflictSub: { fontSize: 12, color: palette.textMuted, marginTop: 4, lineHeight: 16 },
  conflictRow: { flexDirection: "row", gap: 8, marginTop: 10 },
  conflictBtn: { minHeight: 44, justifyContent: "center", flex: 1, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.warning, borderRadius: 12, padding: 10, alignItems: "center" },
  conflictBtnText: { fontSize: 12, fontWeight: "700", color: palette.text, textAlign: "center" },
  mediaEntryRow: { flexDirection: "row", gap: 10, marginTop: 12 },
  mediaJobsBox: { marginTop: 10, gap: 6 },
  mediaJobRow: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: 12, padding: 10 },
  mediaJobError: { color: palette.danger, fontWeight: "900" },
  mediaJobText: { flex: 1, fontSize: 12, color: palette.textMuted },
  mediaRetryBtn: { borderWidth: 1, borderColor: palette.primary, borderRadius: 999, paddingHorizontal: 12, minHeight: 48, justifyContent: "center" },
  mediaRetryText: { fontSize: 12, fontWeight: "700", color: palette.primaryText },
  lastCatCard: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.primary, borderRadius: 14, padding: 12, marginTop: 14 },
  lastCatText: { flex: 1, fontSize: 12, fontWeight: "700", color: palette.text },
  formatHint: { fontSize: 12, color: palette.textMuted, marginTop: 8, lineHeight: 16 },
  catCardActive: { borderColor: palette.primary, borderWidth: 1.6, backgroundColor: palette.primaryTintBg },
  catIconActive: { backgroundColor: palette.primary },
  selectBtn: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: palette.surface, borderRadius: 18, borderWidth: 1, borderColor: palette.border, paddingHorizontal: 14, minHeight: 52 },
  modalHead: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 10 },
  modalX: { width: 36, height: 36, borderRadius: 999, backgroundColor: palette.surfaceElevated, alignItems: "center", justifyContent: "center" },
  pickerEmpty: { fontSize: 14, color: palette.textMuted, textAlign: "center", paddingVertical: 24 },
  foldToggle: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 48, paddingVertical: 8 },
  foldToggleText: { fontSize: 12, fontWeight: "700", color: palette.primaryText },
  chipWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  aiPrivacy: { fontSize: 12, lineHeight: 16, color: palette.textMuted, marginTop: 6, marginBottom: 4 },
  subChip: { flexDirection: "row", alignItems: "center", gap: 5, minHeight: 48, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 9 },
  subChipActive: { backgroundColor: palette.primary, borderColor: palette.primary },
  subChipText: { fontSize: 14, fontWeight: "700", color: palette.text },
  continueBtn: { backgroundColor: palette.primary, borderRadius: 16, paddingVertical: 15, alignItems: "center", marginTop: 22 },
  continueBtnText: { color: palette.onPrimary, fontSize: 14, fontWeight: "700" },
  summaryCard: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: 16, padding: 13, marginBottom: 12 },
  summaryLabel: { fontSize: 12, color: palette.textMuted, fontWeight: "700" },
  summaryValue: { fontSize: 16, fontWeight: "700", color: palette.text, marginTop: 2 },
  summarySub: { fontSize: 12, color: palette.textMuted, marginTop: 2 },
  summaryChangeBtn: { flexDirection: "row", alignItems: "center", gap: 3, minHeight: 48, borderWidth: 1, borderColor: palette.primary, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 },
  summaryChangeText: { fontSize: 14, fontWeight: "700", color: palette.primaryText },
  expandPanel: { backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: 16, padding: 12, marginBottom: 14 },
  fieldError: { fontSize: 14, color: palette.danger, fontWeight: "700", marginTop: 5, marginBottom: 10 },
  inputError: { borderColor: palette.danger, borderWidth: 1.4 },
  suggestChip: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", borderWidth: 1, borderColor: palette.primary, borderRadius: 999, paddingHorizontal: 12, minHeight: 48, marginTop: 8 },
  suggestChipText: { fontSize: 14, fontWeight: "700", color: palette.primaryText },
  aiReviewBox: { borderWidth: 1, borderColor: palette.border, backgroundColor: palette.primaryTintBg, borderRadius: 16, padding: 12, marginBottom: 12 },
  aiReviewTitle: { fontSize: 14, fontWeight: "700", color: palette.text },
  aiReviewDismiss: { fontSize: 12, fontWeight: "700", color: palette.textMuted },
  aiChip: { flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface, borderRadius: 999, paddingHorizontal: 12, minHeight: 48 },
  aiChipText: { fontSize: 12, fontWeight: "700", color: palette.text },
  thumbMoveRow: { flexDirection: "row", justifyContent: "space-between", marginTop: 3 },
  thumbMoveBtn: { backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: 999, width: 26, height: 22, alignItems: "center", justifyContent: "center" },
  thumbMoveText: { fontSize: 14, fontWeight: "700", color: palette.text },
  readinessRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  readinessText: { fontSize: 14, fontWeight: "700", color: palette.text },
  previewBtn: { flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1, borderColor: palette.primary, borderRadius: 999, paddingHorizontal: 12, minHeight: 48 },
  previewBtnText: { fontSize: 14, fontWeight: "700", color: palette.primaryText },
  previewImage: { width: "100%", height: 210, borderRadius: 16, marginBottom: 12 },
  previewTitle: { fontSize: 20, fontWeight: "900", color: palette.text },
  previewPrice: { fontSize: 16, fontWeight: "700", color: palette.primaryText, marginTop: 5 },
  previewMeta: { fontSize: 14, color: palette.textMuted, marginTop: 7, lineHeight: 17 },
  previewDesc: { fontSize: 14, color: palette.text, marginTop: 12, lineHeight: 20 },
  previewSpecRow: { flexDirection: "row", justifyContent: "space-between", gap: 12, paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: palette.border },
  previewSpecLabel: { fontSize: 14, color: palette.textMuted, fontWeight: "700" },
  previewSpecValue: { fontSize: 14, color: palette.text, fontWeight: "700" },
  svcHint: {
    fontSize: 12,
    color: palette.textMuted,
    marginTop: 4,
    fontStyle: "italic"
  }
});
