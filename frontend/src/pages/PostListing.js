import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useNavigate as rawUseNavigate, useSearchParams as rawUseSearchParams } from "react-router-dom";
import { compressImageFile as rawCompressImageFile, captureVideoPoster as rawCaptureVideoPoster, validateVideo as rawValidateVideo } from "@/lib/mediaCompression";
import api, { formatApiError as rawFormatApiError, API_BASE as RAW_API_BASE, tokenStore as rawTokenStore } from "@/lib/api";
import { uploadSignedFile as rawUploadSignedFile } from "@/lib/signedUpload";
import { enqueueSyncTask } from "@/lib/syncWiring";
import { putMediaBlob } from "@/lib/mediaBlobStore";
import { makeIdempotencyKey } from "@/lib/syncEngine";
import TaxonomyFields, { missingRequiredFields as rawMissingRequiredFields, visibleFields as rawVisibleFields } from "@/components/TaxonomyFields";
import { trackEvent as rawTrackEvent } from "@/lib/analytics";
import {
    allowedPriceModes as rawAllowedPriceModes, droppedFieldLabels as rawDroppedFieldLabels, generatedDescription as rawGeneratedDescription,
    isMeaningfulDraft as rawIsMeaningfulDraft, makeClientId as rawMakeClientId, preserveCompatibleFields as rawPreserveCompatibleFields,
    priceModeOf as rawPriceModeOf, sellerTypeDefault as rawSellerTypeDefault, suggestedTitle as rawBuildSuggestedTitle,
    validateAiFieldSuggestion as rawValidateAiFieldSuggestion,
    visibleFieldErrors as rawVisibleFieldErrors,
    nextEmptyRequiredFieldKey as rawNextEmptyRequiredFieldKey,
} from "@/lib/postingJourney";
import { Upload, X, Image as ImageIcon, Video, Check, MapPin, ChevronLeft, Sparkles, Camera as CameraIcon, Sparkle, Locate, Gavel, Briefcase, Wrench, Film, Tag, Search, Eye, Trash2, History, Phone, ChevronDown, Box, TriangleAlert, Pencil, Circle } from "lucide-react";
import { useAuth as rawUseAuth } from "@/contexts/AuthContext";
import { useI18n as rawUseI18n, tr as rawTr } from "@/contexts/I18nContext";
import { useCountry as rawUseCountry } from "@/contexts/CountryContext";
const MapCanvas = lazy(() => import("@/components/MapCanvas"));
import { countryCenter } from "@/lib/reelsMap";
import LocationPicker from "@/components/LocationPicker";
import { ExpectedDaysLine } from "@/components/listings/ValuationPanel";
import { captionTrackSrc } from "@/lib/captions";
import QualityScorePanel from "@/components/listings/QualityScore";
import DuplicateWarningPanel from "@/components/listings/DuplicateWarning";
import SafetyNotice from "@/components/SafetyNotice";
import {
    DisclosureField, IdentifierField, RiskPreviewPanel,
} from "@/components/listings/TrustBits";
import {
    declarationError as rawDeclarationError, disclosureRequired as rawDisclosureRequired, identifierKindFor as rawIdentifierKindFor,
} from "@/lib/trust";
import { PremiumCategoryIcon } from "@/lib/categoryIcons";
import {
    selectionToIds as rawSelectionToIds, selectionNames as rawSelectionNames, selectionCoords as rawSelectionCoords,
    fetchSelectionById as rawFetchSelectionById, resolveLegacySelection as rawResolveLegacySelection,
} from "@/lib/locationSelection";
import { confirmDialog as rawConfirmDialog, promptDialog as rawPromptDialog } from "@/lib/appDialog";
import { privacyRegionsOf } from "@/lib/privacyAck";
import { stashPendingAction as rawStashPendingAction, loginUrlFor } from "@/lib/guestGate";
import { advanceToTestId } from "@/lib/formUx";
import { POST_STEP_KEYS, migrateWizardStep, stepPartForField } from "@/lib/pickerFields";
import ListingImageGrid from "@/components/listings/ListingImageGrid";


const BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff\u{e0000}-\u{e007f}]/gu;
function safeStr(v, max = 300) { try { if (typeof v !== "string") return ""; return v.replace(BIDI_RE, "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "").slice(0, max); } catch (_) { return ""; } }
function safeNum(v, max = 1e15) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return 0; if (typeof v === "string" && !/^\d{1,15}(\.\d{1,4})?$/.test(v.trim())) return 0; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; } catch (_) { return 0; } }
function safeInt(v, max = 1e9) { return Math.floor(safeNum(v, max)); }
function numOrNull(v) { try { if (v == null) return null; const n = safeNum(v); return n > 0 ? n : null; } catch (_) { return null; } }
function safeId(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : null; } catch (_) { return null; } }
function safeKey(v) { try { const s = typeof v === "string" ? v : ""; return /^[A-Za-z0-9_-]{1,64}$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype" ? s : ""; } catch (_) { return ""; } }
function isObj(v) { try { return !!v && typeof v === "object" && !Array.isArray(v); } catch (_) { return false; } }
function safeUrl(v) { try { const s = safeStr(v, 2048).trim(); if (!s || /[\s\\]/.test(s)) return ""; if (s.startsWith("/") && !s.startsWith("//")) return s; const u = new URL(s); return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? u.href : ""; } catch (_) { return ""; } }
function safeInternalPath(v) { try { const s = safeStr(v, 2048).trim(); return s.startsWith("/") && !s.startsWith("//") && !/[\s\\]/.test(s) ? s : ""; } catch (_) { return ""; } }
function safeDateTime(v) { try { const s = safeStr(v, 64).trim(); if (!s) return null; const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); const d = new Date(s); if (Number.isNaN(d.getTime())) return null; if (m) { const chk = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); if (chk.getUTCFullYear() !== +m[1] || chk.getUTCMonth() !== +m[2] - 1 || chk.getUTCDate() !== +m[3]) return null; } return d.toISOString(); } catch (_) { return null; } }
function safeCountry(v) { try { const s = typeof v === "string" ? v.trim().toUpperCase() : ""; return /^[A-Z]{2}$/.test(s) ? s : ""; } catch (_) { return ""; } }
function safeLang(v) { try { const s = typeof v === "string" ? v.trim() : ""; return /^[a-z]{2}(-[A-Za-z]{2})?$/.test(s) ? s : ""; } catch (_) { return ""; } }
function safeCurrency(v) { try { const s = typeof v === "string" ? v.trim().toUpperCase() : ""; return /^[A-Z]{3}$/.test(s) ? s : ""; } catch (_) { return ""; } }
function safeCoord(v, min, max) { try { if (typeof v === "boolean" || v == null || typeof v === "object") return null; if (typeof v === "string" && !/^-?\d{1,3}(\.\d{1,10})?$/.test(v.trim())) return null; const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : null; } catch (_) { return null; } }
function safeLat(v) { return safeCoord(v, -90, 90); }
function safeLng(v) { return safeCoord(v, -180, 180); }
function safePhone(v) { try { if (typeof v !== "string" && typeof v !== "number") return ""; const s = String(v).trim().replace(/[\s()-]/g, ""); if (!/^\+?\d{6,15}$/.test(s)) return ""; return s; } catch (_) { return ""; } }
function safePrimitives(raw, maxStr = 500) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 100)) { if (k === "__proto__" || k === "constructor" || k === "prototype") continue; try { const v = raw[k]; if (typeof v === "string") out[k] = safeStr(v, maxStr); else if (typeof v === "number" && Number.isFinite(v)) out[k] = Math.max(-1e15, Math.min(v, 1e15)); else if (typeof v === "boolean" || v === null) out[k] = v; } catch (_) {} } } catch (_) {} return out; }
function safeDeep(v, depth = 0) { try { if (typeof v === "string") return safeStr(v, 1000); if (typeof v === "number") return Number.isFinite(v) ? Math.max(-1e15, Math.min(v, 1e15)) : 0; if (typeof v === "boolean" || v === null) return v; if (depth >= 4) return null; if (Array.isArray(v)) { const out = []; for (const it of v.slice(0, 100)) { try { out.push(safeDeep(it, depth + 1)); } catch (_) { out.push(null); } } return out; } if (isObj(v)) { const out = {}; for (const k of Object.keys(v).slice(0, 100)) { if (!/^[A-Za-z0-9_-]{1,64}$/.test(k) || k === "__proto__" || k === "constructor" || k === "prototype") continue; try { out[k] = safeDeep(v[k], depth + 1); } catch (_) {} } return out; } return null; } catch (_) { return null; } }
function cleanList(raw, cleaner, cap = 200) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, cap)) { let c = null; try { c = cleaner(it); } catch (_) { c = null; } const key = c && (c.id || c.key); if (c && key && !seen.has(key)) { seen.add(key); out.push(c); } } return out; }
function tr(v) { try { const r = rawTr(v); return typeof r === "string" ? safeStr(r, 2000) : safeStr(v, 2000); } catch (_) { return safeStr(v, 2000); } }
function strictPrice(v) { try { const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v.trim() : ""; return /^\d{1,12}(\.\d{1,3})?$/.test(s) ? s : ""; } catch (_) { return ""; } }
const SORT_KEYS = ["newest","oldest","price_asc","price_desc","popular","nearest","farthest"];
function safeSort(v) { return SORT_KEYS.includes(v) ? v : "newest"; }
function safeDays(v) { const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : ""; return ["1","7","30"].includes(s) ? s : ""; }
function safeCursor(v) { try { const s = typeof v === "string" ? v : ""; return s.length >= 1 && s.length <= 1024 && !/[\s\\\u0000-\u001f\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff]/.test(s) && s !== "__proto__" ? s : null; } catch (_) { return null; } }
function cleanImages(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) { arr = []; } for (const it of arr.slice(0, 40)) { const u = safeUrl(it); if (u && !seen.has(u)) { seen.add(u); out.push(u); if (out.length >= 30) break; } } return out; }
function cleanSeller(raw) { if (!isObj(raw)) return null; const out = safeDeep(raw) || {}; try { out.id = safeId(raw.id); } catch (_) { out.id = null; } try { out.name = safeStr(raw.name, 200); } catch (_) { out.name = ""; } try { out.avatar_url = safeUrl(raw.avatar_url); } catch (_) { out.avatar_url = ""; } try { out.verified = raw.verified === true; } catch (_) { out.verified = false; } try { out.has_phone = raw.has_phone === true; } catch (_) { out.has_phone = false; } try { out.phone_reveal_available = raw.phone_reveal_available === true; } catch (_) { out.phone_reveal_available = false; } try { out.phone_full = safePhone(raw.phone_full); } catch (_) { out.phone_full = ""; } try { out.country_code = safeCountry(raw.country_code); } catch (_) { out.country_code = ""; } try { out.seller_type = safeKey(raw.seller_type); } catch (_) { out.seller_type = ""; } try { if ("created_at" in raw) out.created_at = safeDateTime(raw.created_at); } catch (_) { out.created_at = null; } return out; }
function cleanListing(raw) { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null; const out = safeDeep(raw) || {}; out.id = id; try { out.slug = safeKey(raw.slug); } catch (_) { out.slug = ""; } try { out.title = safeStr(raw.title, 500); } catch (_) { out.title = ""; } try { out.description = safeStr(raw.description, 10000); } catch (_) { out.description = ""; } try { out.city = safeStr(raw.city, 100); } catch (_) { out.city = ""; } try { out.district = safeStr(raw.district, 100); } catch (_) { out.district = ""; } try { out.category = safeKey(raw.category); } catch (_) { out.category = ""; } try { out.subcategory = safeKey(raw.subcategory); } catch (_) { out.subcategory = ""; } try { out.status = safeKey(raw.status); } catch (_) { out.status = ""; } try { out.listing_format = safeKey(raw.listing_format); } catch (_) { out.listing_format = ""; } try { out.seller_type = safeKey(raw.seller_type); } catch (_) { out.seller_type = ""; } try { out.country_code = safeCountry(raw.country_code); } catch (_) { out.country_code = ""; } try { out.currency = safeCurrency(raw.currency); } catch (_) { out.currency = ""; } try { out.currency_code = safeCurrency(raw.currency_code); } catch (_) { out.currency_code = ""; } try { out.user_id = safeId(raw.user_id); } catch (_) { out.user_id = null; } try { if ("price" in raw) out.price = safeNum(raw.price); } catch (_) { delete out.price; } try { out.images = cleanImages(raw.images); } catch (_) { out.images = []; } try { out.videos = cleanImages(raw.videos); } catch (_) { out.videos = []; } try { out.lat = safeLat(raw.lat); } catch (_) { out.lat = null; } try { out.lng = safeLng(raw.lng); } catch (_) { out.lng = null; } try { out.views = safeInt(raw.views); } catch (_) { out.views = 0; } try { out.is_auction = raw.is_auction === true; } catch (_) { out.is_auction = false; } try { out.show_phone = raw.show_phone !== false; } catch (_) { out.show_phone = true; } try { out.contact_phone = safePhone(raw.contact_phone); } catch (_) { out.contact_phone = ""; } try { out.seller = cleanSeller(raw.seller); } catch (_) { out.seller = null; } try { const cf = isObj(raw.custom_fields) ? (safeDeep(raw.custom_fields) || {}) : {}; if ("model_3d_url" in cf) cf.model_3d_url = safeUrl(raw.custom_fields.model_3d_url); if ("company_name" in cf) cf.company_name = safeStr(raw.custom_fields.company_name, 200); out.custom_fields = cf; } catch (_) { out.custom_fields = {}; } try { if ("created_at" in raw) out.created_at = safeDateTime(raw.created_at); } catch (_) { out.created_at = null; } try { if ("expires_at" in raw) out.expires_at = safeDateTime(raw.expires_at); } catch (_) { out.expires_at = null; } try { if ("confirmed_available_at" in raw) out.confirmed_available_at = safeDateTime(raw.confirmed_available_at); } catch (_) { out.confirmed_available_at = null; } return out; }
function cleanListings(raw) { return cleanList(raw, cleanListing, 200); }
function itemsOf(data) { try { if (Array.isArray(data)) return data; if (isObj(data) && Array.isArray(data.items)) return data.items; return []; } catch (_) { return []; } }
function cleanSubcategory(raw) { if (!isObj(raw)) return null; const key = safeKey(raw.key); if (!key) return null; const out = safeDeep(raw) || {}; out.key = key; try { out.name = safeStr(raw.name, 200); } catch (_) {} try { out.name_ar = safeStr(raw.name_ar, 200); } catch (_) {} try { out.name_en = safeStr(raw.name_en, 200); } catch (_) {} return out; }
function cleanOptionsDetail(raw) { const out = []; try { for (const o of (Array.isArray(raw) ? raw : []).slice(0, 200)) { if (!isObj(o)) continue; const k = typeof o.key === "number" && Number.isFinite(o.key) ? String(o.key) : safeStr(o.key, 128); if (!k) continue; out.push({ key: k, label: safeStr(o.label, 200), label_ar: safeStr(o.label_ar, 200) }); } } catch (_) {} return out; }
function cleanFieldDef(f) { if (!isObj(f)) return null; const fk = safeKey(f.key); if (!fk) return null; const fo = safeDeep(f) || {}; fo.key = fk; fo.options_detail = cleanOptionsDetail(f.options_detail); if (Array.isArray(f.variants)) { fo.variants = f.variants.slice(0, 20).map((v) => { if (!isObj(v)) return null; const vo = safeDeep(v) || {}; vo.key = safeKey(v.key) || fk; vo.options_detail = cleanOptionsDetail(v.options_detail); return vo; }).filter(Boolean); } return fo; }
function cleanCategory(raw) { if (!isObj(raw)) return null; const key = safeKey(raw.key); if (!key) return null; const out = safeDeep(raw) || {}; out.key = key; try { out.name = safeStr(raw.name, 200); } catch (_) {} try { out.name_ar = safeStr(raw.name_ar, 200); } catch (_) {} try { out.name_en = safeStr(raw.name_en, 200); } catch (_) {} try { out.subcategories = cleanList(raw.subcategories, cleanSubcategory, 100); } catch (_) { out.subcategories = []; } try { out.fields = Array.isArray(raw.fields) ? raw.fields.slice(0, 100).map(cleanFieldDef).filter(Boolean) : []; } catch (_) { out.fields = []; } return out; }
function cleanCategories(raw) { return cleanList(raw, cleanCategory, 200); }
function safeCfObject(raw) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 50)) { const key = safeKey(k); if (!key) continue; try { const v = raw[k]; if (typeof v === "string") { const s = safeStr(v, 200); if (s) out[key] = s; } else if (typeof v === "number" && Number.isFinite(v)) out[key] = Math.max(-1e15, Math.min(v, 1e15)); else if (typeof v === "boolean") out[key] = v; else if (Array.isArray(v)) { const arr = []; for (const it of v.slice(0, 20)) { if (typeof it === "string") { const s = safeStr(it, 200); if (s && !arr.includes(s)) arr.push(s); } else if (typeof it === "number" && Number.isFinite(it) && !arr.includes(it)) arr.push(it); } if (arr.length) out[key] = arr; } } catch (_) {} } } catch (_) {} return out; }
function cleanSelection(raw) { const out = {}; try { if (!isObj(raw)) return out; for (const k of Object.keys(raw).slice(0, 20)) { const key = safeKey(k); if (!key) continue; try { const v = raw[k]; if (!isObj(v)) continue; const id = safeId(v.id); if (!id) continue; const node = safeDeep(v) || {}; node.id = id; node.name = safeStr(v.name, 200); if ("name_ar" in node) node.name_ar = safeStr(v.name_ar, 200); if ("name_en" in node) node.name_en = safeStr(v.name_en, 200); out[key] = node; } catch (_) {} } } catch (_) {} return out; }
function cleanUser(raw) { if (!isObj(raw)) return null; const out = safeDeep(raw) || {}; try { out.id = safeId(raw.id); } catch (_) { out.id = null; } try { out.name = safeStr(raw.name, 200); } catch (_) { out.name = ""; } try { out.email = safeStr(raw.email, 320); } catch (_) { out.email = ""; } try { out.city = safeStr(raw.city, 100); } catch (_) { out.city = ""; } try { out.country_code = safeCountry(raw.country_code); } catch (_) { out.country_code = ""; } try { out.role = safeKey(raw.role); } catch (_) { out.role = ""; } try { out.phone = safePhone(raw.phone); } catch (_) { out.phone = ""; } try { out.phone_full = safePhone(raw.phone_full); } catch (_) { out.phone_full = ""; } try { out.phone_verified = raw.phone_verified === true; } catch (_) { out.phone_verified = false; } try { out.verified = raw.verified === true; } catch (_) { out.verified = false; } try { if ("show_phone" in raw) out.show_phone = raw.show_phone === true; } catch (_) { delete out.show_phone; } try { out.location_id = safeId(raw.location_id); } catch (_) { out.location_id = null; } try { out.city_id = safeId(raw.city_id); } catch (_) { out.city_id = null; } try { if (isObj(raw.seller_trust)) { out.seller_trust = safeDeep(raw.seller_trust) || {}; out.seller_trust.score = safeNum(raw.seller_trust.score, 10000); } } catch (_) {} return out; }
function errorDetail(e, fallback) { try { const d = e && e.response && e.response.data && e.response.data.detail; return typeof d === "string" && d.trim() ? safeStr(d, 500) : fallback; } catch (_) { return fallback; } }
function useI18n() { let r = {}; try { const v = rawUseI18n(); if (isObj(v)) r = v; } catch (_) {} let lang = ""; try { lang = safeLang(r.lang); } catch (_) {} const t = (v) => { try { const x = typeof r.t === "function" ? r.t(v) : ""; return typeof x === "string" ? safeStr(x, 500) : safeStr(v, 500); } catch (_) { return safeStr(v, 500); } }; const pickName = (o) => { try { const x = typeof r.pickName === "function" ? r.pickName(o) : ""; return safeStr(x, 300); } catch (_) { return ""; } }; const pickLabel = (o) => { try { const x = typeof r.pickLabel === "function" ? r.pickLabel(o) : ""; return safeStr(x, 300); } catch (_) { return ""; } }; return { t, tr, lang, pickName, pickLabel }; }
function useAuth() { let r = {}; try { const v = rawUseAuth(); if (isObj(v)) r = v; } catch (_) {} const rawUser = r.user; const user = useMemo(() => { try { return cleanUser(rawUser); } catch (_) { return null; } }, [rawUser]); let loading = false; try { loading = r.loading === true; } catch (_) {} const logout = async (...a) => { try { if (typeof r.logout === "function") return await r.logout(...a); } catch (_) {} return undefined; }; const updateUser = (patch) => { try { if (typeof r.updateUser === "function") return r.updateUser(isObj(patch) ? (safeDeep(patch) || {}) : patch); } catch (_) {} return undefined; }; return { user, loading, logout, updateUser }; }
function useCountry() { let r = {}; try { const v = rawUseCountry(); if (isObj(v)) r = v; } catch (_) {} let country = ""; try { country = safeCountry(r.country); } catch (_) {} const setCountry = (v) => { const c = safeCountry(v); if (!c) return; try { if (typeof r.setCountry === "function") r.setCountry(c); } catch (_) {} }; const openPicker = (...a) => { try { if (typeof r.openPicker === "function") return r.openPicker(...a); } catch (_) {} return undefined; }; return { country, setCountry, openPicker }; }
// --- PostListing hardening helpers (local slice) ---
function cleanMedia(raw, cap = 30) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) {} for (const it of arr.slice(0, 60)) { const u = safeUrl(it); if (u && !seen.has(u)) { seen.add(u); out.push(u); if (out.length >= cap) break; } } return out; }
function deepForm(v, depth = 0) { try { if (typeof v === "string") return safeStr(v, 5000); if (typeof v === "number") return Number.isFinite(v) ? Math.max(-1e15, Math.min(v, 1e15)) : null; if (typeof v === "boolean" || v === null) return v; if (depth >= 4) return null; if (Array.isArray(v)) return v.slice(0, 50).map((it) => { try { return deepForm(it, depth + 1); } catch (_) { return null; } }); if (isObj(v)) { const out = {}; for (const k of Object.keys(v).slice(0, 100)) { if (!/^[A-Za-z0-9_-]{1,64}$/.test(k) || ["__proto__","constructor","prototype"].includes(k)) continue; try { const val = deepForm(v[k], depth + 1); if (val !== undefined) out[k] = val; } catch (_) {} } return out; } return null; } catch (_) { return null; } }
function cleanCfForm(raw, stripIdentifiers = false) { const out = isObj(raw) ? (deepForm(raw) || {}) : {}; if (stripIdentifiers) { delete out.vin; delete out.imei; } try { if ("model_3d_url" in out) out.model_3d_url = safeUrl(raw.model_3d_url); } catch (_) { out.model_3d_url = ""; } for (const k of ["image_thumbnails","video_posters"]) { try { if (k in out) out[k] = cleanMedia(raw[k]); } catch (_) { out[k] = []; } } for (const k of ["is_story","is_auction","negotiable"]) { if (k in out && out[k] !== true) delete out[k]; } for (const k of ["post_type","price_mode","pricing_type","auction_duration","seller_type","salary_currency","salary_period"]) { try { if (k in out) { const v = safeKey(raw[k]); if (v) out[k] = v; else delete out[k]; } } catch (_) { delete out[k]; } } try { if ("end_date" in out && out.end_date) { const d = safeDateTime(out.end_date); if (d) out.end_date = d; } } catch (_) {} return out; }
function cleanDefects(raw) { if (!isObj(raw)) return null; let status = ""; try { status = ["none_declared","has_defects"].includes(raw.status) ? raw.status : ""; } catch (_) {} if (!status) return null; let items = []; try { items = Array.isArray(raw.items) ? raw.items.slice(0, 20).map((it) => typeof it === "string" ? safeStr(it, 500) : (deepForm(it) || {})).filter((it) => it !== "") : []; } catch (_) {} return { status, items }; }
function cleanForm(raw) { const f = isObj(raw) ? raw : {}; const out = {}; const get = (k, d) => { try { return f[k] === undefined ? d : f[k]; } catch (_) { return d; } };
  out.category = safeKey(get("category", "")); out.subcategory = safeKey(get("subcategory", ""));
  out.title = safeStr(get("title", ""), 1000); out.description = safeStr(get("description", ""), 20000);
  const priceRaw = get("price", ""); out.price = typeof priceRaw === "number" && Number.isFinite(priceRaw) ? String(priceRaw) : safeStr(priceRaw, 64);
  out.currency = safeCurrency(get("currency", "")); out.custom_fields = cleanCfForm(get("custom_fields", {}));
  out.images = cleanMedia(get("images", []), 30); out.videos = cleanMedia(get("videos", []), 5);
  out.video_captions = (Array.isArray(get("video_captions", [])) ? get("video_captions", []) : []).slice(0, 5).map((c) => safeUrl(c));
  out.city = safeStr(get("city", ""), 200); out.district = safeStr(get("district", ""), 200);
  out.location = cleanSelection(get("location", {})); out.lat = safeLat(get("lat", null)); out.lng = safeLng(get("lng", null));
  out.show_phone = get("show_phone", true) !== false;
  out.contact_phone = safeStr(get("contact_phone", ""), 32).replace(/[^\d+ ]/g, "");
  out.contact_phone_source = get("contact_phone_source", "account") === "custom" ? "custom" : "account";
  out.defects_declaration = cleanDefects(get("defects_declaration", null));
  out.listing_mode = ["standard","barter","rental"].includes(get("listing_mode", "standard")) ? get("listing_mode", "standard") : "standard";
  out.barter = isObj(get("barter", null)) ? (deepForm(get("barter", null)) || null) : null;
  const gw = get("giveaway", null);
  out.giveaway = isObj(gw) ? {
    kind: ["giveaway","reuse","donation"].includes(gw.kind) ? gw.kind : "giveaway",
    condition: ["new","like_new","good","used","needs_repair"].includes(gw.condition) ? gw.condition : "good",
    pickup_only: gw.pickup_only !== false,
    no_resale_pledge: gw.no_resale_pledge === true,
  } : null;
  if (out.barter) { out.barter.want_category = safeKey(out.barter.want_category); out.barter.want_text = safeStr(out.barter.want_text, 500); out.barter.cash_difference = ["none","pay","receive","either"].includes(out.barter.cash_difference) ? out.barter.cash_difference : "none"; }
  out.rental_terms = isObj(get("rental_terms", null)) ? (deepForm(get("rental_terms", null)) || null) : null;
  if (out.rental_terms) { for (const k of ["min_days","max_days","min_condition_photos"]) if (k in out.rental_terms) out.rental_terms[k] = safeInt(out.rental_terms[k], 365); if ("deposit_amount" in out.rental_terms) out.rental_terms.deposit_amount = out.rental_terms.deposit_amount == null ? null : safeNum(out.rental_terms.deposit_amount); }
  const sv = get("short_video", null); out.short_video = isObj(sv) && sv.enabled === true ? { enabled: true, duration_seconds: Math.min(60, Math.max(1, safeInt(sv.duration_seconds, 60) || 30)) } : null;
  const mo = get("min_offer_amount", ""); out.min_offer_amount = mo == null ? "" : (typeof mo === "number" && Number.isFinite(mo) ? String(mo) : safeStr(mo, 64));
  out.min_offer_visibility = ["hidden", "private"].includes(get("min_offer_visibility", "public")) ? "hidden" : "public";
  const pt = safeKey(get("post_type", "")); if (pt) out.post_type = pt;
  return out; }
function cleanCountryMeta(raw) { if (!isObj(raw)) return null; const code = safeCountry(raw.code); if (!code) return null; const out = safeDeep(raw) || {}; out.code = code; try { out.currency = safeCurrency(raw.currency || raw.currency_code); out.currency_code = out.currency; } catch (_) { out.currency = ""; } try { out.name_ar = safeStr(raw.name_ar, 100); } catch (_) {} try { out.name_en = safeStr(raw.name_en, 100); } catch (_) {} try { out.name = safeStr(raw.name, 100); } catch (_) {} try { out.flag = safeStr(raw.flag, 16); } catch (_) {} return out; }
function cleanCountries(raw) { return cleanList(raw, cleanCountryMeta, 300); }
function cleanAiReview(raw) { if (!isObj(raw)) return null; const out = {}; const get = (k) => { try { return raw[k]; } catch (_) { return undefined; } };
  out.category_key = safeKey(get("category_key")); out.subcategory_key = safeKey(get("subcategory_key"));
  out.title = safeStr(get("title"), 1000); out.description = safeStr(get("description"), 20000);
  const conf = (v) => { const n = numOrNull(v); return n == null ? null : Math.min(n, 1); };
  out.confidence = conf(get("confidence")); out.price_confidence = conf(get("price_confidence"));
  const range = isObj(get("suggested_price_range")) ? get("suggested_price_range") : {};
  out.suggested_price_range = { min: numOrNull(range.min), max: numOrNull(range.max), mid: numOrNull(range.mid), confidence: conf(range.confidence), sample_size: safeInt(range.sample_size, 1000000) };
  out.suggested_price_min = numOrNull(get("suggested_price_min")); out.suggested_price_max = numOrNull(get("suggested_price_max"));
  out.sample_size = safeInt(get("sample_size"), 1000000);
  let sugg = []; try { sugg = Array.isArray(raw.field_suggestions) ? raw.field_suggestions : []; } catch (_) {}
  out.field_suggestions = sugg.slice(0, 50).map((it) => { if (!isObj(it)) return null; const key = safeKey(it.key); if (!key || ["vin","imei"].includes(key)) return null; let value = null; try { value = deepForm(it.value); } catch (_) {} return { key, value, confidence: conf(it.confidence) }; }).filter(Boolean);
  return out; }
function cleanDraftMeta(raw) { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null; let version = 0; try { version = safeInt(raw.version, 1000000); } catch (_) {} return { id, version }; }
function cleanDraft(raw) { if (!isObj(raw)) return null; const id = safeId(raw.id); if (!id) return null; const get = (k) => { try { return raw[k]; } catch (_) { return undefined; } };
  const aiState = isObj(get("ai_state")) ? get("ai_state") : {}; const web = isObj(aiState.web) ? aiState.web : {};
  const formLike = cleanForm({ category: get("category"), subcategory: get("subcategory"), title: get("title"), description: get("description"),
    price: get("price") == null ? "" : String(get("price")), currency: get("currency"), custom_fields: cleanCfForm(get("custom_fields"), true),
    images: get("images"), videos: get("videos"), video_captions: get("video_captions"), city: get("city"), district: get("district"), location: web.location,
    lat: get("lat"), lng: get("lng"), show_phone: get("show_phone"), contact_phone: web.contact_phone != null ? web.contact_phone : get("contact_phone"),
    contact_phone_source: web.contact_phone_source || get("contact_phone_source"), defects_declaration: get("defects_declaration"),
    listing_mode: get("listing_mode"), barter: get("barter"), rental_terms: get("rental_terms"), short_video: get("short_video"),
    min_offer_amount: get("min_offer_amount"), min_offer_visibility: get("min_offer_visibility"), post_type: get("post_type") });
  return { ...formLike, id, version: safeInt(get("version"), 1000000),
    kind: ["create","edit"].includes(get("kind")) ? get("kind") : "create",
    listing_id: safeId(get("listing_id")), country_code: safeCountry(get("country_code")),
    price: strictPrice(get("price")) ? Number(strictPrice(get("price"))) : null,
    location_id: safeId(get("location_id")), district_id: safeId(get("district_id")), city_id: safeId(get("city_id")), region_id: safeId(get("region_id")),
    created_at: safeDateTime(get("created_at")), updated_at: safeDateTime(get("updated_at")),
    ai_state: { publish_key: safeStr(aiState.publish_key, 128) || null, ai_review: cleanAiReview(aiState.ai_review),
      web: { contact_phone: formLike.contact_phone, contact_phone_source: formLike.contact_phone_source, location: formLike.location, wizard_step: Number.isInteger(web.wizard_step) && web.wizard_step >= 0 && web.wizard_step <= 7 ? (web.wizard_steps === 6 ? Math.min(5, web.wizard_step) : migrateWizardStep(web.wizard_step)) : null } } }; }
function cleanDrafts(raw) { return cleanList(raw, cleanDraft, 100); }
function cleanPriceHint(raw) { if (!isObj(raw)) return null; const out = { p25: numOrNull(raw.p25), p75: numOrNull(raw.p75), median: numOrNull(raw.median), sample_size: safeInt(raw.sample_size, 1000000), confidence: numOrNull(raw.confidence) ? Math.min(numOrNull(raw.confidence), 1) : null }; return out.median == null && out.p25 == null ? null : out; }
function cleanDiscovery(raw) { if (!isObj(raw)) return null; const out = safeDeep(raw) || {}; try { out.missing = Array.isArray(raw.missing) ? raw.missing.slice(0, 50).map((x) => safeStr(isObj(x) ? (x.label || x.key || "") : x, 200)).filter(Boolean) : []; } catch (_) { out.missing = []; } try { if ("quality_score" in out) out.quality_score = Math.min(100, safeInt(raw.quality_score, 100)); } catch (_) {} try { if ("score" in out) out.score = Math.min(100, safeInt(raw.score, 100)); } catch (_) {} return out; }
function cleanUpload(raw) { if (!isObj(raw)) return null; const id = safeStr(raw.id, 64); if (!id) return null; let file = null; try { file = raw.file && typeof raw.file === "object" ? raw.file : null; } catch (_) {} return { id, name: safeStr(raw.name, 200), type: ["image","video","model"].includes(raw.type) ? raw.type : "image", progress: Math.min(100, safeInt(raw.progress, 100)), status: ["uploading","done","error"].includes(raw.status) ? raw.status : "uploading", url: safeUrl(raw.url) || null, error: raw.error ? safeStr(raw.error, 300) : null, file }; }
function cleanUploads(raw) { const out = [], seen = new Set(); let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) {} for (const it of arr.slice(0, 50)) { const c = cleanUpload(it); if (c && !seen.has(c.id)) { seen.add(c.id); out.push(c); } } return out; }
function cleanLegacyMap(raw) { if (!isObj(raw)) return null; const strMap = (v) => { const out = {}; try { if (isObj(v)) for (const k of Object.keys(v).slice(0, 500)) { if (["__proto__","constructor","prototype"].includes(k)) continue; try { const val = v[k]; if (typeof val === "string") out[safeStr(k, 200)] = safeStr(val, 200); } catch (_) {} } } catch (_) {} return out; };
  const subMig = {}; try { if (isObj(raw.subcategory_migration)) for (const k of Object.keys(raw.subcategory_migration).slice(0, 500)) { try { const v = raw.subcategory_migration[k]; if (isObj(v)) subMig[safeStr(k, 200)] = { category: safeKey(v.category), subcategory: safeKey(v.subcategory), extra_fields: cleanCfForm(v.extra_fields, true) }; } catch (_) {} } } catch (_) {}
  const aliases = {}; try { if (isObj(raw.value_aliases)) for (const k of Object.keys(raw.value_aliases).slice(0, 200)) { const key = safeKey(k); if (key) aliases[key] = strMap(raw.value_aliases[k]); } } catch (_) {}
  return { category_migration: strMap(raw.category_migration), subcategory_migration: subMig, field_key_aliases: strMap(raw.field_key_aliases), value_aliases: aliases }; }
function cleanFieldErrors(raw) { const out = {}; try { if (isObj(raw)) for (const k of Object.keys(raw).slice(0, 100)) { const key = safeStr(k, 64); if (!key || ["__proto__","constructor","prototype"].includes(key)) continue; try { const v = safeStr(raw[k], 500); if (v) out[key] = v; } catch (_) {} } } catch (_) {} return out; }

function cleanLocalSnapshot(raw) { if (!isObj(raw) || !isObj(raw.form)) return null; const form = cleanForm({ ...raw.form, custom_fields: cleanCfForm(raw.form.custom_fields, true) }); return { form, meta: cleanDraftMeta(raw.meta), publishKey: safeStr(raw.publishKey, 128) || null, aiReview: cleanAiReview(raw.aiReview), step: raw.step === 2 ? 2 : 1, wizardStep: Number.isInteger(raw.wizardStep) && raw.wizardStep >= 0 && raw.wizardStep <= 7 ? (raw.wizardSteps === 6 ? Math.min(5, raw.wizardStep) : migrateWizardStep(raw.wizardStep)) : null }; }
function useNavigate() { let raw = null; try { raw = rawUseNavigate(); } catch (_) {} return useCallback((to, opts) => { const path = safeInternalPath(to); if (!path || typeof raw !== "function") return; try { return raw(path, isObj(opts) ? { replace: opts.replace === true } : undefined); } catch (_) {} }, [raw]); }
function useSearchParams() { let raw = null; try { const v = rawUseSearchParams(); raw = Array.isArray(v) ? v[0] : null; } catch (_) {} const params = { get: (k) => { try { const v = raw && typeof raw.get === "function" ? raw.get(safeStr(k, 64)) : null; return typeof v === "string" ? safeStr(v, 500) : null; } catch (_) { return null; } } }; return [params, () => {}]; }
const API_BASE = safeUrl(RAW_API_BASE) || "";
const tokenStore = { getAccess: () => { try { const v = rawTokenStore && typeof rawTokenStore.getAccess === "function" ? rawTokenStore.getAccess() : ""; return typeof v === "string" && v.length <= 4096 && !/\s/.test(v) ? v : ""; } catch (_) { return ""; } } };
function formatApiError(detail) { try { const v = rawFormatApiError(typeof detail === "string" ? safeStr(detail, 500) : detail); return typeof v === "string" ? safeStr(v, 500) : ""; } catch (_) { return typeof detail === "string" ? safeStr(detail, 500) : ""; } }
function trackEvent(event, props) { try { rawTrackEvent(safeKey(event), safePrimitives(props, 200)); } catch (_) {} }
async function compressImageFile(file) { try { const r = await rawCompressImageFile(file); if (!isObj(r)) return { file: null, thumbFile: null, error: "bad" }; return { file: r.file && typeof r.file === "object" ? r.file : null, thumbFile: r.thumbFile && typeof r.thumbFile === "object" ? r.thumbFile : null, width: safeInt(r.width, 12000) || null, height: safeInt(r.height, 12000) || null, dhash: typeof r.dhash === "string" && /^[0-9a-f]{16}$/.test(r.dhash) ? r.dhash : null, quality: isObj(r.quality) ? r.quality : null, error: safeStr(r.error, 200) }; } catch (_) { return { file: null, thumbFile: null, error: "bad" }; } }
async function captureVideoPoster(file) { try { const r = await rawCaptureVideoPoster(file); if (!isObj(r)) return { posterFile: null, duration: null }; return { posterFile: r.posterFile && typeof r.posterFile === "object" ? r.posterFile : null, duration: safeNum(r.duration, 86400), width: safeInt(r.width, 12000) || null, height: safeInt(r.height, 12000) || null }; } catch (_) { return { posterFile: null, duration: null }; } }
function validateVideo(v) { try { const r = rawValidateVideo({ size: safeInt(isObj(v) ? v.size : 0, 200000000), duration: safeNum(isObj(v) ? v.duration : null, 86400) }); return { ok: isObj(r) && r.ok === true }; } catch (_) { return { ok: false }; } }
function cleanFieldDefs(raw) { const out = []; let arr = []; try { arr = Array.isArray(raw) ? raw : []; } catch (_) {} for (const f of arr.slice(0, 100)) { if (!isObj(f)) continue; const key = safeKey(f.key); if (!key) continue; const o = cleanFieldDef(f); if (!o) continue; o.required = f.required === true; out.push(o); } return out; }
function missingRequiredFields(cat, sub, cf, exclude) { try { return cleanFieldDefs(rawMissingRequiredFields(cleanCategory(cat), safeKey(sub), cleanCfForm(cf), Array.isArray(exclude) ? exclude.map(safeKey).filter(Boolean) : [])); } catch (_) { return []; } }
function visibleFields(cat, sub, cf) { try { return cleanFieldDefs(rawVisibleFields(cleanCategory(cat), safeKey(sub), cleanCfForm(cf))); } catch (_) { return []; } }
function allowedPriceModes(category) { try { const r = rawAllowedPriceModes(safeKey(category)); const modes = Array.isArray(r) ? r.filter((m) => ["fixed","negotiable","free","on_request"].includes(m)) : []; return modes.length ? [...new Set(modes)] : ["fixed","negotiable","free","on_request"]; } catch (_) { return ["fixed","negotiable","free","on_request"]; } }
function droppedFieldLabels(dropped, cats, pickLabel) { try { const r = rawDroppedFieldLabels(Array.isArray(dropped) ? dropped.map(safeKey).filter(Boolean) : [], cleanCategories(cats), typeof pickLabel === "function" ? pickLabel : (x) => safeStr(x && x.key, 100)); return Array.isArray(r) ? r.slice(0, 50).map((x) => safeStr(x, 200)).filter(Boolean) : []; } catch (_) { return []; } }
function generatedDescription(lines) { try { const clean = Array.isArray(lines) ? lines.slice(0, 50).map((x) => safeStr(x, 1000)).filter(Boolean) : []; const r = rawGeneratedDescription(clean); return typeof r === "string" ? safeStr(r, 20000) : clean.join("\n"); } catch (_) { return Array.isArray(lines) ? lines.map((x) => safeStr(x, 1000)).filter(Boolean).join("\n") : ""; } }
function isMeaningfulDraft(form) { try { return rawIsMeaningfulDraft(cleanForm(form)) === true; } catch (_) { const f = cleanForm(form); return Boolean(f.category || f.title || f.description || f.images.length); } }
function makeClientId(prefix) { try { const r = rawMakeClientId(safeKey(prefix) || "web"); const s = safeStr(r, 128); if (s && /^[A-Za-z0-9_-]+$/.test(s)) return s; } catch (_) {} return `web_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`; }
// Explicit auction terms for the publish body (new server contract):
// major form values -> *_minor at the ISO scale of the form currency
// (x1000 for KWD/BHD/OMR, x100 otherwise), duration/end_date -> ends_at
// (epoch ms, computed at publish time). The draft payload is left
// untouched — custom_fields still carries the form values for restore,
// and the server may also derive terms from it.
function buildAuctionTerms(form) { try {
    if (!isObj(form)) return null;
    const cf = isObj(form.custom_fields) ? form.custom_fields : {};
    const isAuction = cf.is_auction === true || form.category === "auctions"
        || form.listing_format === "auction";
    if (!isAuction) return null;
    const scale = ["KWD", "BHD", "OMR"].includes(safeCurrency(form.currency)) ? 1000 : 100;
    const minor = (v) => { const t = strictPrice(v); return t ? Math.round(Number(t) * scale) : 0; };
    const start = minor(form.price) || minor(cf.starting_bid);
    if (!(start > 0)) return null;
    const terms = { start_price_minor: start };
    const inc = minor(cf.min_increment) || minor(cf.bid_increment);
    if (inc > 0) terms.min_increment_minor = inc;
    const buyNow = minor(cf.buy_now_price);
    if (buyNow > 0) terms.buy_now_price_minor = buyNow;
    const reserve = minor(cf.reserve_price);
    if (reserve > 0) terms.reserve_price_minor = reserve;
    let endsAt = 0;
    if (cf.auction_duration === "custom_date" || (!cf.auction_duration && cf.end_date)) {
        const iso = safeDateTime(cf.end_date);
        endsAt = iso ? new Date(iso).getTime() : 0;
    }
    if (!(endsAt > Date.now())) {
        const days = { "3_days": 3, "5_days": 5, "7_days": 7 }[cf.auction_duration] || 7;
        endsAt = Date.now() + days * 24 * 3600 * 1000;
    }
    terms.ends_at = endsAt;
    return terms;
} catch (_) { return null; } }
function preserveCompatibleFields(args) { const a = isObj(args) ? args : {}; try { const r = rawPreserveCompatibleFields({ categories: cleanCategories(a.categories), categoryKey: safeKey(a.categoryKey), subcategoryKey: safeKey(a.subcategoryKey), customFields: cleanCfForm(a.customFields) }); return { fields: cleanCfForm(isObj(r) ? r.fields : {}), dropped: Array.isArray(r && r.dropped) ? r.dropped.map(safeKey).filter(Boolean) : [] }; } catch (_) { return { fields: {}, dropped: [] }; } }
function visibleFieldErrors(errors, gate) { try { const r = rawVisibleFieldErrors(isObj(errors) ? errors : {}, isObj(gate) ? gate : {}); return isObj(r) ? r : {}; } catch (_) { return {}; } }
function nextEmptyRequiredFieldKey(fields, values, afterKey) { try { return safeKey(rawNextEmptyRequiredFieldKey(Array.isArray(fields) ? fields : [], isObj(values) ? values : {}, safeKey(afterKey))); } catch (_) { return ""; } }
function priceModeOf(form) { try { const r = rawPriceModeOf(cleanForm(form)); return ["fixed","negotiable","free","on_request"].includes(r) ? r : "fixed"; } catch (_) { return "fixed"; } }
function sellerTypeDefault(user) { try { const r = rawSellerTypeDefault(cleanUser(user)); return safeKey(r) || "individual"; } catch (_) { return "individual"; } }
function buildSuggestedTitle(form, cat, sub, pickName, labels) { try { const r = rawBuildSuggestedTitle(cleanForm(form), cleanCategory(cat), cleanSubcategory(sub), typeof pickName === "function" ? pickName : () => "", safePrimitives(labels, 50)); return typeof r === "string" ? safeStr(r, 1000) : ""; } catch (_) { return ""; } }
function validateAiFieldSuggestion(args) { const a = isObj(args) ? args : {}; const sugg = isObj(a.suggestion) ? a.suggestion : {}; const key = safeKey(sugg.key); if (!key || ["vin","imei"].includes(key)) return false; try { return rawValidateAiFieldSuggestion({ categories: cleanCategories(a.categories), categoryKey: safeKey(a.categoryKey), subcategoryKey: safeKey(a.subcategoryKey), suggestion: { key, value: deepForm(sugg.value) } }) === true; } catch (_) { return false; } }
function declarationError(decl, required) { try { const r = rawDeclarationError(cleanDefects(decl), required === true); return typeof r === "string" ? safeStr(r, 500) : ""; } catch (_) { return required === true && !cleanDefects(decl) ? "declaration_required" : ""; } }
function disclosureRequired(category, subcategory, postType) { try { return rawDisclosureRequired(safeKey(category), safeKey(subcategory), safeKey(postType)) === true; } catch (_) { return false; } }
function identifierKindFor(category) { try { const r = rawIdentifierKindFor(safeKey(category)); return ["vin","imei"].includes(r) ? r : null; } catch (_) { return null; } }
function selectionToIds(sel) { try { const r = rawSelectionToIds(cleanSelection(sel)); const out = {}; if (isObj(r)) for (const k of ["location_id","district_id","city_id","region_id","adm1_id","adm2_id","adm3_id"]) { try { const id = safeId(r[k]); if (id) out[k] = id; } catch (_) {} } return out; } catch (_) { return {}; } }
function selectionNames(sel) { try { const r = rawSelectionNames(cleanSelection(sel)); return { city: safeStr(isObj(r) ? r.city : "", 200), district: safeStr(isObj(r) ? r.district : "", 200) }; } catch (_) { return { city: "", district: "" }; } }
function selectionCoords(sel) { try { const r = rawSelectionCoords(cleanSelection(sel)); const lat = safeLat(isObj(r) ? r.lat : null), lng = safeLng(isObj(r) ? r.lng : null); return lat != null && lng != null ? { lat, lng } : null; } catch (_) { return null; } }
async function fetchSelectionById(id, cc, lang) { const sid = safeId(id), country = safeCountry(cc); if (!sid || !country) return {}; try { return cleanSelection(await rawFetchSelectionById(sid, country, safeLang(lang) || "ar")); } catch (_) { return {}; } }
async function resolveLegacySelection(cc, city, district, lang) { const country = safeCountry(cc); if (!country) return {}; try { return cleanSelection(await rawResolveLegacySelection(country, safeStr(city, 200), safeStr(district, 200), safeLang(lang) || "ar")); } catch (_) { return {}; } }
async function confirmDialog(msg) { try { return await rawConfirmDialog(safeStr(msg, 1000)) === true; } catch (_) { return false; } }
async function promptDialog(msg, def) { try { const r = await rawPromptDialog(safeStr(msg, 1000), safeStr(def, 500)); return typeof r === "string" ? safeStr(r, 1000) : null; } catch (_) { return null; } }
function stashPendingAction(storage, action, ctx) { try { if (action !== "publish") return; rawStashPendingAction(storage, "publish", {}); } catch (_) {} }

export default function PostListing() {
    const nav = useNavigate();
    const [searchParams] = useSearchParams();
    const editId = safeId(searchParams.get("edit"));
    // Abandoned-draft notification: /post?draft=<id> resumes THAT
    // draft, not whichever banner row the user happens to tap.
    const resumeDraftId = safeId(searchParams.get("draft"));
    // Post-737 audit: demand/seller notifications heal to
    // /post?category=<key>&sub=<key>&q=<words>; the form ignored
    // all three, so the preselection the tap promised was lost.
    const prefillCategory = safeKey(searchParams.get("category"));
    const prefillSubcategory = safeKey(searchParams.get("sub"));
    const prefillTitle = safeStr(searchParams.get("q"), 200).trim();
    // Stories upload CTA (/post?video=1) was ignored: the seller
    // published a normal listing instead of a story. The intent
    // sets is_story from the first render (edit/draft-resume win).
    const videoIntent = searchParams.get("video") === "1"
        && !editId && !resumeDraftId;
    const { user, loading } = useAuth();
    const { t, pickName, pickLabel, lang } = useI18n();
    const { country: ctxCountryCode, openPicker } = useCountry();
    const [rawStep, setRawStep] = useState(editId ? 2 : 1);
    const [rawWizardStep, setRawWizardStep] = useState(0);
    const [rawCategories, setCategories] = useState([]);
    const [rawCountries, setCountries] = useState([]);
    const [rawBusy, setBusy] = useState(false);
    const [rawErr, setErr] = useState("");
    const [rawQualityWarnings, setQualityWarnings] = useState([]);
    const [rawDiscovery, setDiscovery] = useState(null);
    const [rawDiscoveryBusy, setDiscoveryBusy] = useState(false);
    const previewDiscovery = async () => {
        if (rawDiscoveryBusy === true || !claimAction("discovery")) return;
        setDiscoveryBusy(true);
        try {
            const f = cleanForm(formRef.current || form);
            const { data } = await api.post("/listings/discovery-preview", {
                title: f.title, description: f.description,
                price: strictPrice(f.price) ? Number(strictPrice(f.price)) : null,
                category: f.category, city: f.city, district: f.district,
                custom_fields: cleanCfForm(f.custom_fields, true), images: f.images,
                post_type: safeKey(f.custom_fields.post_type) || f.post_type || "offer",
            });
            setDiscovery(cleanDiscovery(data));
        } catch (e) {
            setErr(errorDetail(e, tr("تعذر تقييم اكتمال الإعلان")));
        } finally { setDiscoveryBusy(false); releaseAction("discovery"); }
    };
    // Phase 3 (3D): two-stage journey state.
    const [rawCatQuery, setCatQuery] = useState("");
    const [rawSubQuery, setSubQuery] = useState("");
    const [rawPriceMoreOpen, setPriceMoreOpen] = useState(false);
    const [rawReadinessMoreOpen, setReadinessMoreOpen] = useState(false);
    const [rawDrafts, setDrafts] = useState([]);
    const [rawDraftMeta, setDraftMeta] = useState(null); // {id, version}
    const [rawDraftState, setDraftState] = useState(""); // saving|saved|conflict|error
    const [rawDraftConflict, setDraftConflict] = useState(null);
    const [rawFieldErrors, setRawFieldErrors] = useState({});
    // Error gate (design §9): red only after a publish attempt or
    // after touching a field and leaving it — never on page open.
    const [rawAttempted, setAttempted] = useState(false);
    const [rawTouched, setTouched] = useState([]);
    const [rawPriceHint, setPriceHint] = useState(null);
    const [rawPriceHintBusy, setPriceHintBusy] = useState(false);
    const [rawValuationDays, setValuationDays] = useState(null);
    const [rawLocationOpen, setLocationOpen] = useState(true);
    const [rawContactOpen, setContactOpen] = useState(true);
    // One-page journey: the category picker collapses to a summary once
    // the classification is complete; the description editor lives
    // behind "additional details" because it is smart-filled (below).
    const [rawCategoryOpen, setCategoryOpen] = useState(false);
    const [rawShowPreview, setShowPreview] = useState(false);
    const [keyboardOpen, setKeyboardOpen] = useState(false);
    // Phase 3 (3F): AI suggestions are reviewed, never auto-applied.
    const [rawAiReview, setRawAiReview] = useState(null);
    const [rawCatSuggestion, setCatSuggestion] = useState(null);
    const publishKeyRef = useRef(null);
    const draftDirtyRef = useRef(false);
    const formRef = useRef(null);
    const stepRef = useRef(rawStep);
    const draftMetaRef = useRef(null);
    const saveChainRef = useRef(Promise.resolve());
    const lastSavedDraftHashRef = useRef("");
    const persistDraftRef = useRef(null);
    const autosaveSuppressedRef = useRef(false);
    const aiReviewRef = useRef(null);
    const originalCfRef = useRef(null); // edit: stored custom_fields snapshot
    const listingFormRef = useRef(null); // edit: live listing form (discard target)
    const hydratedRef = useRef(false);
    const startedRef = useRef(false);
    const prevGeneratedDescRef = useRef("");
    // Set when the seller manually clears/shortens the description:
    // smart-fill must not fight them by refilling it.
    const descAutoSuppressedRef = useRef(false);
    const funnel = (event, categoryKey) => trackEvent(event, {
        category: safeKey(categoryKey) || safeKey(formRef.current && formRef.current.category) || undefined,
        country_code: safeCountry(activeCountryCode) || undefined,
    });
    const lastCategory = (() => {
        try {
            if (!user || !user.id || !ctxCountryCode) return null;
            const v = JSON.parse(localStorage.getItem(
                `hp_last_category:${user.id}:${ctxCountryCode}`) || "null"); if (!isObj(v)) return null; const category = safeKey(v.category); return category ? { category, subcategory: safeKey(v.subcategory) } : null; }
        catch (_) { return null; }
    })();
    const [rawForm, setRawForm] = useState({
        category: "",
        subcategory: "",
        title: (!editId && !resumeDraftId && prefillTitle) || "",
        description: "",
        price: "",
        currency: "", // from market country, never hard-coded
        custom_fields: videoIntent ? { is_story: true } : {},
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
        giveaway: null,
        rental_terms: null,
        short_video: null,
        min_offer_amount: "",
        min_offer_visibility: "public",
    });
    const [rawIdentifierValue, setIdentifierValue] = useState("");
    const [rawIdentifierClear, setIdentifierClear] = useState(false);
    const [rawExistingIdentifiers, setExistingIdentifiers] = useState(null);
    const originalDisclosureRef = useRef(null);
    const step = rawStep === 2 ? 2 : 1;
    const setStep = (v) => setRawStep((prev) => { const next = typeof v === "function" ? v(prev === 2 ? 2 : 1) : v; return next === 2 ? 2 : 1; });
    // 6-step journey: photos, category, details, price+location,
    // title+description, contact+review. Draft step 1/2 kept
    // for API compatibility; wizard step persists in ai_state.web
    // + the local snapshot.
    const wizardStep = Number.isInteger(rawWizardStep)
        ? Math.min(5, Math.max(0, rawWizardStep)) : 0;
    const wizardRef = useRef(0);
    const setWizardStep = (v) => setRawWizardStep((prev) => {
        const cur = Number.isInteger(prev) ? Math.min(5, Math.max(0, prev)) : 0;
        const next = typeof v === "function" ? v(cur) : v;
        const clamped = Number.isInteger(next)
            ? Math.min(5, Math.max(0, next)) : cur;
        wizardRef.current = clamped;
        return clamped;
    });
    const busy = rawBusy === true;
    const err = safeStr(rawErr, 1000);
    const qualityWarnings = Array.isArray(rawQualityWarnings) ? rawQualityWarnings.slice(0, 50).map((x) => safeStr(x, 300)).filter(Boolean) : [];
    const discovery = cleanDiscovery(rawDiscovery);
    const discoveryBusy = rawDiscoveryBusy === true;
    const catQuery = safeStr(rawCatQuery, 200);
    const subQuery = safeStr(rawSubQuery, 200);
    const priceMoreOpen = rawPriceMoreOpen === true;
    const readinessMoreOpen = rawReadinessMoreOpen === true;
    const drafts = cleanDrafts(rawDrafts);
    const draftMeta = cleanDraftMeta(rawDraftMeta);
    const draftState = ["saving","saved","conflict","error"].includes(rawDraftState) ? rawDraftState : "";
    const draftConflict = cleanDraft(rawDraftConflict);
    const fieldErrors = cleanFieldErrors(rawFieldErrors);
    const attempted = rawAttempted === true;
    const touchedKeys = Array.isArray(rawTouched)
        ? rawTouched.filter((k) => typeof k === "string").slice(0, 200) : [];
    const shownErrors = visibleFieldErrors(fieldErrors,
        { attempted, touched: touchedKeys });
    // Forms-restructure names for the same gate (one state, two
    // vocabularies): title/price live revalidation reads
    // touchedFields/submitAttempted, everything else reads
    // touchedKeys/attempted/shownErrors — they can never diverge.
    const submitAttempted = attempted;
    const setSubmitAttempted = setAttempted;
    const touchedFields = Object.fromEntries(
        touchedKeys.map((k) => [k, true]));
    const setTouchedFields = (updater) => setTouched((prev) => {
        const current = Object.fromEntries(
            (Array.isArray(prev) ? prev : []).map((k) => [k, true]));
        const next = typeof updater === "function"
            ? updater(current) : updater;
        return isObj(next)
            ? Object.keys(next).filter((k) => next[k]).slice(0, 200)
            : [];
    });
    const markTouched = (key) => {
        const k = safeKey(key);
        if (k) setTouched((prev) => (Array.isArray(prev) && prev.includes(k)
            ? prev : [...(Array.isArray(prev) ? prev : []), k].slice(0, 200)));
    };
    const clearFieldError = (key) => setRawFieldErrors((prev) => {
        const next = { ...cleanFieldErrors(prev) };
        delete next[key];
        return next;
    });
    // Smooth auto-advance to the next section/field (design §2-3),
    // respecting reduced motion; focus only when asked (fields).
    const scrollToTestId = (testid, focus = false) => {
        window.setTimeout(() => {
            try {
                const el = document.querySelector(
                    `[data-testid="${testid}"]`);
                if (!el) return;
                el.scrollIntoView({
                    behavior: window.matchMedia(
                        "(prefers-reduced-motion: reduce)").matches
                        ? "auto" : "smooth",
                    block: focus ? "center" : "start",
                });
                if (focus && typeof el.focus === "function") {
                    el.focus({ preventScroll: true });
                }
            } catch (_) {}
        }, 90);
    };
    const setFieldErrors = (updater) => setRawFieldErrors((prev) => cleanFieldErrors(typeof updater === "function" ? updater(cleanFieldErrors(prev)) : updater));
    const priceHint = cleanPriceHint(rawPriceHint);
    const priceHintBusy = rawPriceHintBusy === true;
    const valuationDays = rawValuationDays == null ? null : safeInt(rawValuationDays, 3650);
    const locationOpen = rawLocationOpen === true;
    const contactOpen = rawContactOpen === true;
    const categoryOpen = rawCategoryOpen === true;
    const showPreview = rawShowPreview === true;
    const aiReview = cleanAiReview(rawAiReview);
    const setAiReview = (updater) => setRawAiReview((prev) => cleanAiReview(typeof updater === "function" ? updater(cleanAiReview(prev)) : updater));
    const catSuggestion = isObj(rawCatSuggestion) && safeKey(rawCatSuggestion.category) ? { category: safeKey(rawCatSuggestion.category), subcategory: safeKey(rawCatSuggestion.subcategory), confidence: numOrNull(rawCatSuggestion.confidence) ? Math.min(numOrNull(rawCatSuggestion.confidence), 1) : null } : null;
    const form = cleanForm(rawForm);
    const setForm = (updater) => setRawForm((prev) => cleanForm(typeof updater === "function" ? updater(cleanForm(prev)) : updater));
    const identifierValue = safeStr(rawIdentifierValue, 64).replace(/[^A-Za-z0-9-]/g, "");
    const identifierClear = rawIdentifierClear === true;
    const existingIdentifiers = isObj(rawExistingIdentifiers) ? (safeDeep(rawExistingIdentifiers) || {}) : null;
    const actionBusyRef = useRef(new Set());
    const claimAction = (key) => { if (actionBusyRef.current.has(key)) return false; actionBusyRef.current.add(key); return true; };
    const releaseAction = (key) => { actionBusyRef.current.delete(key); };

    useEffect(() => {
        if (loading !== true && !user) { try { stashPendingAction(window.localStorage, "publish", {}); } catch (_) {} const search = typeof window !== "undefined" && window.location ? safeStr(window.location.search, 500) : ""; const here = typeof window !== "undefined" && window.location ? safeStr(window.location.pathname, 200) : "/post"; nav(loginUrlFor(`${here}${search}`), { replace: true }); }
    }, [loading, user, nav]);

    useEffect(() => {
        api.get("/meta/categories", { params: { lang } })
            .then(({ data }) => setCategories(cleanCategories(itemsOf(data))))
            .catch(() => { setCategories([]); setErr(tr("تعذر تحميل الفئات")); });
        api.get("/meta/countries")
            .then(({ data }) => setCountries(cleanCountries(itemsOf(data))))
            .catch(() => { setCountries([]); setErr(tr("تعذر تحميل الدول")); });
    }, [lang, ctxCountryCode]); // dialect labels: refetch on country switch

    // Derived values must be computed BEFORE any useEffect that depends on them
    // (otherwise we get a "Cannot access ... before initialization" TDZ error).
    const safeCategories = cleanCategories(rawCategories);
    const safeCountries = cleanCountries(rawCountries);
    const cat = safeCategories.find((c) => c.key === form.category) || null;
    const activeCountryCode = safeCountry(ctxCountryCode) || safeCountry(user && user.country_code) || "";
    const country = safeCountries.find((c) => c.code === activeCountryCode) || null;
    // Phase 3 (3G): format over a real category (legacy auctions dual-read).
    const listingFormat = form.custom_fields.is_story === true ? "story"
        : (form.custom_fields.is_auction === true || form.category === "auctions") ? "auction"
        : "standard";
    const isAuction = listingFormat === "auction";
    useEffect(() => { formRef.current = form; }, [form]);
    useEffect(() => { stepRef.current = step; }, [step]);
    // Batch 4: sticky next/publish bar sits above the keyboard
    // (bottom nav hides then) and respects the safe area.
    useEffect(() => {
        const vv = typeof window !== "undefined" ? window.visualViewport : null;
        if (!vv) return undefined;
        const onResize = () => setKeyboardOpen(window.innerHeight - vv.height > 140);
        vv.addEventListener("resize", onResize);
        return () => vv.removeEventListener("resize", onResize);
    }, []);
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
    const normAr = (v) => safeStr(v, 500).toLowerCase()
        .replace(/[ً-ٰٟ]/g, "").replace(/[إأآ]/g, "ا") // i18n-data: Arabic normalization
        .replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/ؤ/g, "و") // i18n-data: Arabic normalization
        .replace(/ئ/g, "ي").replace(/ـ/g, "").trim(); // i18n-data: Arabic normalization
    const nodeHaystack = (node) => { const n = isObj(node) ? node : {}; const syn = Array.isArray(n.search_synonyms_ar) ? n.search_synonyms_ar.slice(0, 50).map((x) => safeStr(x, 200)) : []; const labels = isObj(n.label_ar_by_country) ? Object.values(n.label_ar_by_country).slice(0, 50).map((x) => safeStr(x, 200)) : []; return normAr([safeStr(n.name, 200), safeStr(n.name_ar, 200), safeStr(n.name_en, 200), safeKey(n.key), ...syn, ...labels].filter(Boolean).join(" ")); };
    const catSearchResults = (() => {
        const q = normAr(catQuery);
        if (q.length < 2) return [];
        const out = [];
        for (const c of safeCategories) {
            if (["auctions", "all"].includes(c.key)) continue; // format, not a category
            if (nodeHaystack(c).includes(q)) out.push({ cat: c, sub: null });
            for (const sub of c.subcategories) {
                if (nodeHaystack(sub).includes(q)) out.push({ cat: c, sub });
            }
        }
        return out.slice(0, 24);
    })();

    // Category change (closure items 1/12): preserve every compatible
    // typed field + media/location/contact/title/price; confirm with the
    // dropped-field list only when something would actually be lost.
    const chooseCategory = async (categoryKeyArg, subcategoryKeyArg = "", extraFieldsArg = {}, optsArg = {}) => {
        let categoryKey = safeKey(categoryKeyArg);
        let subcategoryKey = safeKey(subcategoryKeyArg);
        const extraFields = cleanCfForm(extraFieldsArg);
        const opts = isObj(optsArg) ? { skipConfirm: optsArg.skipConfirm === true, stayStage1: optsArg.stayStage1 === true, noScroll: optsArg.noScroll === true } : {};
        if (!categoryKey) return false;
        const current = cleanForm(formRef.current || form);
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
        // Smart fill: a category with a single subcategory needs no
        // second question — select it instead of asking.
        if (!subcategoryKey) {
            const only = safeCategories.find((c) => c.key === categoryKey);
            if (only && only.subcategories.length === 1) {
                subcategoryKey = only.subcategories[0].key;
            }
        }
        const mirror = { services: "service_type", livestock: "animal_type", realestate: "property_type" }[categoryKey];
        const cf = cleanCfForm({ ...kept, ...extraFields });
        if (mirror && subcategoryKey) cf[mirror] = subcategoryKey;
        // Jobs (4J-1): subcategory is the professional sector; intent is
        // post_type only. Legacy intent-subcategories map to general.
        if (categoryKey === "jobs" && ["job_offer", "job_seeker"].includes(subcategoryKey)) {
            subcategoryKey = "general_jobs";
        }
        if (categoryKey === "cars" && !cf.seller_type) {
            cf.seller_type = sellerTypeDefault(user);
        }
        if (cf.is_auction === true && !cf.auction_duration && !cf.end_date) {
            cf.auction_duration = "7_days";
        }
        setForm((f) => ({ ...f, category: categoryKey, subcategory: subcategoryKey, custom_fields: cf }));
        try {
            if (user && user.id && activeCountryCode) {
                localStorage.setItem(
                    `hp_last_category:${user.id}:${activeCountryCode}`,
                    JSON.stringify({ category: categoryKey, subcategory: subcategoryKey }));
            }
        } catch (_) { /* storage unavailable */ }
        funnel("posting_category_selected", categoryKey);
        if (!opts.stayStage1) setStep(2);
        // One page: collapse the picker once classification is complete
        // (subcategory chosen or none exists; intent still asked inline
        // for jobs/services), so the essentials below take the screen.
        const picked = safeCategories.find((c) => c.key === categoryKey);
        const intentMissing = ["jobs", "services"].includes(categoryKey)
            && !cf.post_type;
        const classificationComplete = !intentMissing && (subcategoryKey
            || !(picked && picked.subcategories.length)
            || cf.is_story === true);
        setCategoryOpen(!classificationComplete);
        // Fresh classification, fresh error gate (HEAD); errors for
        // a still-missing subcategory/intent are kept but stay
        // hidden behind the reset gate until touched/attempted.
        setAttempted(false); setTouched([]);
        setFieldErrors((er) => ({ ...er, category: undefined,
            subcategory: subcategoryKey ? undefined : er.subcategory,
            intent: intentMissing ? er.intent : undefined }));
        // Choosing a category moves the user to the next question
        // (intent panel first, as rendered, then subcategory),
        // otherwise the details section — never leaves them on
        // the grid. Programmatic restores pass noScroll.
        if (!opts.noScroll) {
            if (classificationComplete) setWizardStep(2);
            else advanceToTestId(intentMissing
                ? "intent-panel" : "subcategory-panel");
        }
        return true;
    };

    const localDraftKey = user && user.id
        ? `hp_post_draft:${user.id}:${activeCountryCode || "SA"}:${editId ? `edit:${editId}` : "create"}`
        : null;

    // Load existing listing for editing; an edit draft (server first,
    // then the local snapshot) resumes OVER the live listing (item 2).
    useEffect(() => {
        if (!editId || !user || !user.id) return;
        let alive = true;
        (async () => {
            try {
                const [{ data }, draftsRes] = await Promise.all([
                    api.get(`/listings/${editId}`),
                    api.get("/users/me/listing-drafts").catch(() => ({ data: { drafts: [] } })),
                ]);
                if (!alive) return;
                const listing = isObj(data) ? data : {};
                const disclosure = isObj(listing.disclosure) ? listing.disclosure : {};
                const listingForm = cleanForm({
                    category: listing.category, subcategory: listing.subcategory,
                    title: listing.title, description: listing.description,
                    price: listing.price == null ? "" : String(listing.price),
                    currency: listing.currency, custom_fields: listing.custom_fields,
                    images: listing.images, videos: listing.videos, video_captions: listing.video_captions,
                    city: listing.city, district: listing.district, location: {},
                    lat: listing.lat, lng: listing.lng,
                    show_phone: listing.show_phone !== false,
                    contact_phone: listing.contact_phone,
                    contact_phone_source: listing.contact_phone_source || (listing.contact_phone ? "custom" : "account"),
                    defects_declaration: cleanDefects(disclosure),
                    listing_mode: listing.listing_mode, barter: listing.barter,
                    rental_terms: listing.rental_terms, short_video: listing.short_video,
                    min_offer_amount: listing.min_offer_amount,
                    min_offer_visibility: listing.min_offer_visibility,
                });
                const listingCountry = safeCountry(listing.country_code);
                setExistingIdentifiers(isObj(listing.identifiers) ? listing.identifiers : null);
                originalDisclosureRef.current = {
                    category: listingForm.category,
                    subcategory: listingForm.subcategory,
                    answered: Boolean(listingForm.defects_declaration),
                };
                listingFormRef.current = listingForm;
                originalCfRef.current = cleanCfForm(listing.custom_fields);
                setEditCountry(listingCountry || null);
                if (listingForm.lat != null && listingForm.lng != null) pinManualRef.current = true;
                const editDraft = cleanDrafts(isObj(draftsRes.data) ? draftsRes.data.drafts : [])
                    .find((d) => d.kind === "edit" && d.listing_id === editId);
                let local = null;
                try {
                    local = cleanLocalSnapshot(JSON.parse(localStorage.getItem(
                        `hp_post_draft:${user.id}:${listingCountry || activeCountryCode || "SA"}:edit:${editId}`) || "null"));
                } catch (_) { /* storage unavailable */ }
                if (editDraft) {
                    applyDraft(editDraft, listingForm);
                } else if (local && isMeaningfulDraft(local.form)) {
                    setForm({ ...listingForm, ...local.form });
                    if (local.meta) { setDraftMeta(local.meta); draftMetaRef.current = local.meta; }
                    publishKeyRef.current = local.publishKey;
                    if (local.aiReview) setAiReview(local.aiReview);
                    setDraftState("saved");
                    funnel("draft_resumed", local.form.category);
                } else {
                    setForm(listingForm);
                }
                hydratedRef.current = true;
                const storedId = safeId(listing.location_id) || safeId(listing.district_id)
                    || safeId(listing.city_id) || safeId(listing.region_id);
                const cc = listingCountry || activeCountryCode || "SA";
                const preselect = storedId
                    ? fetchSelectionById(storedId, cc, lang)
                    : resolveLegacySelection(cc, listingForm.city, listingForm.district, lang);
                preselect.then((selection) => {
                    if (selection && Object.keys(selection).length) {
                        setForm((f) => (Object.keys(f.location).length
                            ? f : { ...f, location: cleanSelection(selection) }));
                    }
                }).catch(() => {});
            } catch (_) {
                // S21: edit draft resumes from the local snapshot
                // offline instead of dead-ending on the fetch.
                let local = null;
                try {
                    local = cleanLocalSnapshot(JSON.parse(localStorage.getItem(
                        `hp_post_draft:${user.id}:${activeCountryCode || "SA"}:edit:${editId}`) || "null"));
                } catch (_) { /* storage unavailable */ }
                if (alive && local && isMeaningfulDraft(local.form)) {
                    setForm((f) => ({ ...f, ...local.form }));
                    if (local.meta) { setDraftMeta(local.meta); draftMetaRef.current = local.meta; }
                    publishKeyRef.current = local.publishKey;
                    if (local.aiReview) setAiReview(local.aiReview);
                    setDraftState("error");
                    hydratedRef.current = true;
                    setStep(2);
                    funnel("draft_resumed", local.form.category);
                } else if (alive) toast.error(tr("تعذر تحميل الإعلان"));
            }
        })();
        return () => { alive = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editId, user && user.id]);

    // Edit flow: display pre-Phase-1 listings as stable taxonomy values.
    // The legacy map (category/subcategory/field-key/Arabic-value aliases)
    // comes from the backend; normalization runs once categories + the
    // listing + the map are all loaded.
    const [rawLegacyMap, setLegacyMap] = useState(null);
    const legacyMap = cleanLegacyMap(rawLegacyMap);
    const legacyNormalizedRef = useRef(false);
    useEffect(() => {
        if (!editId) return;
        api.get("/meta/taxonomy-legacy-map")
            .then(({ data }) => setLegacyMap(cleanLegacyMap(data)))
            .catch(() => setLegacyMap({}));
    }, [editId]);

    useEffect(() => {
        if (!editId || !legacyMap || !safeCategories.length || !form.category) return;
        if (legacyNormalizedRef.current) return;
        legacyNormalizedRef.current = true;
        const subHit = legacyMap.subcategory_migration[`${form.category}.${form.subcategory}`] || null;
        const nextCategory = safeKey(subHit && subHit.category)
            || safeKey(legacyMap.category_migration[form.category])
            || form.category;
        const nextCat = safeCategories.find((c) => c.key === nextCategory);
        let nextSubcategory = (subHit && subHit.subcategory) || form.subcategory || "";
        if (nextCat && nextSubcategory
            && !nextCat.subcategories.some((sub) => sub.key === nextSubcategory)) {
            nextSubcategory = "";
        }
        const fieldKeys = new Set((nextCat ? nextCat.fields : []).map((f) => f.key));
        const mapValue = (fieldKey, value) => {
            const aliases = legacyMap.value_aliases[fieldKey] || {};
            const one = (v) => {
                if (typeof v !== "string") return deepForm(v);
                if (aliases[v] !== undefined) return aliases[v];
                const field = nextCat ? nextCat.fields.find((f) => f.key === fieldKey) : null;
                const details = field && Array.isArray(field.options_detail) ? field.options_detail : [];
                const detail = details.find((d) => isObj(d) && d.label_ar === v);
                return detail ? safeStr(detail.key, 200) : safeStr(v, 5000);
            };
            return Array.isArray(value) ? value.map(one) : one(value);
        };
        const nextFields = { ...(subHit ? subHit.extra_fields : {}) };
        for (const [key, value] of Object.entries(form.custom_fields)) {
            const aliasTarget = safeKey(legacyMap.field_key_aliases[key]);
            const targetKey = aliasTarget && fieldKeys.has(aliasTarget) ? aliasTarget : key;
            if (nextFields[targetKey] !== undefined && targetKey !== key) continue;
            nextFields[targetKey] = mapValue(targetKey, value);
        }
        setForm((f) => ({
            ...f,
            category: nextCategory,
            subcategory: nextSubcategory,
            custom_fields: cleanCfForm(nextFields),
        }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editId, rawLegacyMap, rawCategories, form.category]);

    // Create defaults (item 18): last contact wins over profile
    // show_phone; profile city prefilled; a local snapshot resumes.
    useEffect(() => {
        if (editId || !user || !user.id || hydratedRef.current) return;
        hydratedRef.current = true;
        let local = null;
        try { local = cleanLocalSnapshot(JSON.parse(localStorage.getItem(localDraftKey) || "null")); } catch (_) {}
        if (local && isMeaningfulDraft(local.form)) {
            setForm((f) => ({ ...f, ...local.form,
                ...(videoIntent ? { custom_fields: {
                    ...local.form.custom_fields, is_story: true,
                    is_auction: undefined } } : {}) }));
            if (local.meta) { setDraftMeta(local.meta); draftMetaRef.current = local.meta; }
            publishKeyRef.current = local.publishKey;
            if (local.aiReview) setAiReview(local.aiReview);
            if (local.step === 2 || local.form.category) setStep(2);
            if (videoIntent) setWizardStep(0);
            else if (local.wizardStep != null) setWizardStep(local.wizardStep);
            else if (local.form.category) setWizardStep(2);
            setDraftState("saved");
            funnel("draft_resumed", local.form.category);
            return;
        }
        let lastContact = null;
        try { const v = JSON.parse(localStorage.getItem(
            `hp_last_contact:${user.id}:${activeCountryCode || "SA"}`) || "null"); if (isObj(v)) lastContact = { show_phone: typeof v.show_phone === "boolean" ? v.show_phone : undefined, contact_phone_source: v.contact_phone_source === "custom" ? "custom" : v.contact_phone_source === "account" ? "account" : undefined, contact_phone: safeStr(v.contact_phone, 32).replace(/[^\d+ ]/g, "") }; } catch (_) {}
        setForm((f) => ({
            ...f,
            city: f.city || user.city || "",
            show_phone: lastContact && typeof lastContact.show_phone === "boolean"
                ? lastContact.show_phone
                : (typeof user.show_phone === "boolean" ? user.show_phone : f.show_phone),
            contact_phone_source: (lastContact && lastContact.contact_phone_source)
                || (user.phone_verified ? "account" : f.contact_phone_source),
            contact_phone: (lastContact && lastContact.contact_phone) || f.contact_phone || "",
        }));
        if (!user.city) return;
        const cc = safeCountry(user.country_code) || activeCountryCode || "";
        if (!cc) return;
        const storedId = user.location_id || user.city_id;
        const preselect = storedId
            ? fetchSelectionById(storedId, cc, lang)
            : resolveLegacySelection(cc, user.city, "", lang);
        preselect.then((selection) => {
            if (selection && Object.keys(selection).length) {
                setForm((f) => (Object.keys(f.location).length
                    ? f : { ...f, location: cleanSelection(selection), ...selectionNames(selection) }));
            }
        }).catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user && user.id, editId]);

    // Apply the deep-link category once categories are known and
    // only into an untouched classification (a resumed draft or
    // edit always wins over the link).
    const prefillDoneRef = useRef(false);
    useEffect(() => {
        if (prefillDoneRef.current || editId || resumeDraftId) return;
        if (!prefillCategory || !safeCategories.length) return;
        if (form.category) { prefillDoneRef.current = true; return; }
        const match = safeCategories.find((c) => c.key === prefillCategory);
        if (!match) { prefillDoneRef.current = true; return; }
        prefillDoneRef.current = true;
        const sub = (match.subcategories || []).some((s) => s.key === prefillSubcategory)
            ? prefillSubcategory : "";
        chooseCategory(prefillCategory, sub, {}, { skipConfirm: true, noScroll: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [safeCategories, prefillCategory, prefillSubcategory, editId, resumeDraftId]);

    // Keep a new listing's display currency aligned with the selected market.
    // Existing listings retain their stored value and can only be edited after
    // the user switches back to that listing's country.
    const countryCurrency = country && country.currency ? country.currency : "";
    useEffect(() => {
        if (editId || !countryCurrency) return;
        setForm((f) => f.currency === countryCurrency ? f : ({ ...f, currency: countryCurrency }));
    }, [countryCurrency, editId]);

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
            local = user && user.id ? cleanLocalSnapshot(JSON.parse(localStorage.getItem(
                `hp_post_draft:${user.id}:${activeCountryCode}:create`) || "null")) : null;
        } catch (_) { /* storage unavailable */ }
        if (local && isMeaningfulDraft(local.form)) {
            setForm((f) => ({ ...f, ...local.form }));
            if (local.meta) { setDraftMeta(local.meta); draftMetaRef.current = local.meta; }
            publishKeyRef.current = local.publishKey;
            setStep(local.step === 2 || local.form.category ? 2 : 1);
            setDraftState("saved");
        } else {
            setForm((f) => ({
                ...f, category: "", subcategory: "", title: "",
                description: "", price: "",
                custom_fields: videoIntent ? { is_story: true } : {},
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
                const exists = safeCategories.find((c) => c.key === k);
                if (exists) {
                    setCatSuggestion((prev) => isObj(prev) && prev.category === k ? prev
                        : { category: k, subcategory: "", confidence: null });
                    return;
                }
            }
        }
        // No keyword match — fall back to AI suggestion (debounced).
        const tid = setTimeout(async () => {
            try {
                const { data } = await api.post("/ai/suggest-category", { title: form.title.trim() });
                const suggested = isObj(data) ? safeKey(data.category) : "";
                if (!suggested) return;
                if (safeCategories.find((c) => c.key === suggested)) {
                    setCatSuggestion({ category: suggested,
                        subcategory: safeKey(data.subcategory),
                        confidence: numOrNull(data.confidence) ? Math.min(numOrNull(data.confidence), 1) : null });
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
    const [rawUploads, setRawUploads] = useState([]); // [{ id, name, type, progress, status, url, error }]
    const uploads = cleanUploads(rawUploads);
    const setUploads = (updater) => setRawUploads((prev) => cleanUploads(typeof updater === "function" ? updater(cleanUploads(prev)) : updater));

    // Signed direct-to-R2 upload (intent -> presigned PUT ->
    // complete): the Workers API refuses multipart bytes, so the
    // browser PUTs straight to R2; progress comes from the PUT XHR
    // inside uploadSignedFile. Thumbnail/poster rides the same
    // intent as thumb_upload and returns as thumb_url.
    const signedUpload = async (opts) => {
        const out = await rawUploadSignedFile({ api, ...opts });
        const url = safeUrl(isObj(out) ? out.url : "");
        if (!url) throw new Error("upload_failed");
        return { url, thumbUrl: safeUrl(isObj(out) ? out.thumb_url : "") };
    };

    const uploadImage = async (file, onProgress, onThumb) => {
        if (!file || typeof file !== "object" || !(typeof file.size === "number" && Number.isFinite(file.size) && file.size > 0)) throw new Error(tr("تعذر قراءة الصورة، جرّب صورة أخرى"));
        if (file.size > MAX_IMAGE_BYTES) throw new Error(tr("الصورة أكبر من 15 ميجابايت"));
        // Client-side compression (mediaCompression): max 1600px
        // WebP q0.8 + 400px thumbnail, JPEG fallback, EXIF stripped
        // by re-encode, small WebP skipped, original on failure.
        // Pre-generated sizes keep us off Cloudflare Image
        // Transformations (per-unique-image cost) on free R2.
        // dhash (0044 perceptual fingerprint) is computed here
        // and sent as body.dhash on the presigned complete call.
        const { file: compressed, thumbFile, width, height, dhash, error } =
            await compressImageFile(file);
        if (!compressed) {
            throw new Error(tr("تعذر قراءة الصورة، جرّب صورة أخرى"));
        }
        const out = await signedUpload({
            file: compressed, kind: "image", scope: "listing",
            thumbFile, width, height, dhash, onProgress,
        });
        if (out.thumbUrl && typeof onThumb === "function") {
            try { onThumb(out.thumbUrl); } catch (_) { /* best-effort */ }
        }
        return out.url;
    };

    const uploadVideo = async (file, onProgress, onPoster) => {
        if (!file || typeof file !== "object" || !(typeof file.size === "number" && Number.isFinite(file.size) && file.size > 0)) throw new Error(tr("الفيديو أكبر من 60 ميجابايت"));
        if (file.size > MAX_VIDEO_BYTES) throw new Error(tr("الفيديو أكبر من 60 ميجابايت"));
        // No client transcode: validate duration, capture a
        // compressed poster frame, upload the original as-is.
        const { posterFile, duration, width, height } =
            await captureVideoPoster(file);
        const check = validateVideo({ size: file.size, duration });
        if (!check.ok) throw new Error(tr("الفيديو أكبر من 60 ميجابايت"));
        const mimeType = ["video/mp4", "video/webm", "video/quicktime"]
            .includes(file.type) ? file.type
            : (/\.mov$/i.test(file.name || "") ? "video/quicktime"
                : /\.webm$/i.test(file.name || "") ? "video/webm"
                : "video/mp4");
        const out = await signedUpload({
            file, kind: "video", scope: "listing", mimeType,
            thumbFile: posterFile, width, height,
            durationMs: Math.round(duration * 1000), onProgress,
        });
        if (out.thumbUrl && typeof onPoster === "function") {
            try { onPoster(out.thumbUrl); } catch (_) { /* best-effort */ }
        }
        return out.url;
    };

    const uploadModel3D = async (file, onProgress) => {
        if (!file || typeof file !== "object" || !(typeof file.size === "number" && Number.isFinite(file.size) && file.size > 0)) throw new Error(tr("ملف 3D أكبر من 80 ميجابايت"));
        if (file.size > MAX_MODEL_BYTES) throw new Error(tr("ملف 3D أكبر من 80 ميجابايت"));
        const out = await signedUpload({
            file, kind: "document", scope: "listing",
            mimeType: "model/gltf-binary", onProgress,
        });
        return out.url;
    };

    const onFiles = async (files, typeArg = "image") => {
        const type = ["image","video","model"].includes(typeArg) ? typeArg : "image";
        setErr("");
        let arr = [];
        try { arr = Array.from(files || []).filter((f) => f && typeof f === "object" && typeof f.size === "number" && Number.isFinite(f.size) && f.size > 0); } catch (_) { arr = []; }
        if (!arr.length) return;
        // S17 media caps enforced before any upload starts: 30
        // images / 5 videos per listing, counting what is already
        // attached. Excess files are refused with a clear message,
        // never silently dropped after uploading.
        if (type !== "model") {
            const cap = type === "image" ? 30 : 5;
            const current = type === "image" ? form.images.length : form.videos.length;
            const room = Math.max(0, cap - current);
            if (room === 0) {
                setErr(type === "image"
                    ? tr("وصلت للحد الأقصى: 30 صورة للإعلان")
                    : tr("وصلت للحد الأقصى: 5 فيديوهات للإعلان"));
                return;
            }
            if (arr.length > room) {
                setErr(type === "image"
                    ? tr("الحد الأقصى 30 صورة — سيتم رفع ما يكفي فقط")
                    : tr("الحد الأقصى 5 فيديوهات — سيتم رفع ما يكفي فقط"));
                arr = arr.slice(0, room);
            }
        } else {
            arr = arr.slice(0, 1);
        }
        // Seed the progress tracker so the UI shows all files at 0% immediately.
        const seeds = arr.map((f, i) => ({
            id: `${Date.now()}-${i}`,
            name: safeStr(f.name, 200),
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
                const collect = (key) => (extraUrl) => { const u = safeUrl(extraUrl); if (!u) return; setForm((f) => ({
                    ...f,
                    custom_fields: { ...f.custom_fields,
                        [key]: cleanMedia([...(Array.isArray(f.custom_fields[key]) ? f.custom_fields[key] : []), u]) },
                })); };
                const url = type === "image"
                    ? await uploadImage(file, setProg,
                        collect("image_thumbnails"))
                    : type === "video" ? await uploadVideo(file, setProg,
                        collect("video_posters"))
                    : await uploadModel3D(file, setProg);
                setUploads((u) => u.map((it) => it.id === seed.id ? { ...it, progress: 100, status: "done", url } : it));
                return url;
            } catch (e) {
                // S21: keep the picked file durably (IndexedDB) and
                // queue the upload — closing the tab no longer loses it.
                let queued = false;
                try {
                    const blobId = makeIdempotencyKey("blob");
                    const stored = await putMediaBlob(blobId, file, { name: file.name });
                    if (stored.ok) {
                        const r = await enqueueSyncTask({
                            kind: "media_upload",
                            lane: `draft:${localDraftKey || "create"}`,
                            blob_ref: blobId,
                            payload: {
                                kind: type === "video" ? "video" : type === "model" ? "document" : "image",
                                scope: "listing",
                                local_draft_key: localDraftKey,
                            },
                        });
                        queued = r.ok === true;
                    }
                } catch (_) { queued = false; }
                setUploads((u) => u.map((it) => it.id === seed.id ? { ...it, status: "error", error: queued ? tr("حُفظ على الجهاز وسيُرسل عند عودة الاتصال") : (safeStr(e && e.message, 300) || "failed") } : it));
                return null;
            }
        }));
        const okUrls = cleanMedia(results);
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
        const clean = cleanUpload(upload);
        if (!clean || !clean.file || !claimAction(`retry-upload:${clean.id}`)) return;
        setUploads((u) => u.filter((it) => it.id !== clean.id));
        Promise.resolve(onFiles([clean.file], clean.type)).finally(() => releaseAction(`retry-upload:${clean.id}`));
    };
    const moveImage = (index, dir) => setForm((f) => {
        const images = [...f.images];
        if (!Number.isInteger(index) || ![ -1, 1 ].includes(dir) || index < 0 || index >= images.length) return f;
        const target = index + dir;
        if (target < 0 || target >= images.length) return f;
        [images[index], images[target]] = [images[target], images[index]];
        return { ...f, images };
    });
    const reorderImages = (next) => setForm((f) => {
        // dnd-kit hands back the same URL set in a new order; refuse
        // anything else so a drag can never drop or invent a photo.
        if (!Array.isArray(next) || next.length !== f.images.length
            || next.some((u) => !f.images.includes(u))) return f;
        return { ...f, images: next };
    });
    const makeCover = (index) => setForm((f) => {
        const images = [...f.images];
        if (!Number.isInteger(index) || index < 0 || index >= images.length) return f;
        const [picked] = images.splice(index, 1);
        return { ...f, images: [picked, ...images] };
    });

    // Inline validation (design §10): errors keyed by field, first error
    // focused on publish. Required taxonomy fields mirror the server rule.
    const collectErrors = () => {
        const errors = {};
        const cf = form.custom_fields;
        const mode = priceModeOf(form);
        if (!form.category) errors.category = tr("اختر الفئة");
        if (["jobs", "services"].includes(form.category) && !cf.post_type) {
            errors.intent = tr("اختر نية النشر أولًا");
        } else if (cat && cat.subcategories.length
            && !form.subcategory && cf.is_story !== true) {
            errors.subcategory = tr("اختر الفئة الفرعية");
        }
        if (!form.title || form.title.trim().length < 4) errors.title = tr("أدخل عنوانًا من 4 أحرف على الأقل");
        else if (form.title.length > 120) errors.title = tr("العنوان طويل جدًا (120 حرفًا كحد أقصى)");
        // Description is optional (server accepts empty; specs are
        // structured fields and the generate button builds a factual
        // description on demand). Only the length cap blocks.
        if (form.description && form.description.length > 4000) errors.description = tr("الوصف طويل جدًا (4000 حرف كحد أقصى)");
        if (!form.city) errors.city = tr("اختر المدينة");
        if (cf.is_story === true && !form.videos.length) {
            errors.media = tr("الستوري يحتاج فيديو");
        }
        if (isAuction) {
            if (!(strictPrice(form.price) && Number(strictPrice(form.price)) > 0)) errors.price = tr("أدخل سعر البداية");
            const start = strictPrice(form.price) ? Number(strictPrice(form.price)) : 0;
            const inc = strictPrice(cf.min_increment) ? Number(strictPrice(cf.min_increment)) : 0;
            if (cf.min_increment != null && cf.min_increment !== "" && !(inc > 0)) {
                errors.cf_min_increment = tr("أقل زيادة يجب أن تكون أكبر من صفر");
            }
            const buyNow = strictPrice(cf.buy_now_price) ? Number(strictPrice(cf.buy_now_price)) : 0;
            if (cf.buy_now_price != null && cf.buy_now_price !== "" && !(buyNow > start)) {
                errors.cf_buy_now_price = tr("سعر «اشتر الآن» يجب أن يكون أعلى من سعر البداية");
            }
            const reserve = strictPrice(cf.reserve_price) ? Number(strictPrice(cf.reserve_price)) : 0;
            if (cf.reserve_price != null && cf.reserve_price !== "" && !(reserve >= start && reserve > 0)) {
                errors.cf_reserve_price = tr("السعر الاحتياطي لا يقل عن سعر البداية");
            }
            if (cf.auction_duration === "custom_date") {
                const endIso = safeDateTime(cf.end_date);
                const end = endIso ? new Date(endIso) : null;
                if (!end || end.getTime() <= Date.now()) {
                    errors.cf_end_date = tr("اختر تاريخ انتهاء في المستقبل");
                }
            }
        } else if (form.category === "jobs") {
            const min = strictPrice(cf.salary_min) ? Number(strictPrice(cf.salary_min)) : 0;
            const max = strictPrice(cf.salary_max) ? Number(strictPrice(cf.salary_max)) : 0;
            if (((cf.salary_min != null && cf.salary_min !== "") && !(min > 0)) || ((cf.salary_max != null && cf.salary_max !== "") && !(max > 0))) {
                errors.cf_salary_min = tr("أدخل راتبًا صحيحًا أكبر من صفر");
            } else if (min > 0 && max > 0 && max < min) {
                errors.cf_salary_max = tr("الحد الأعلى للراتب لا يقل عن الحد الأدنى");
            }
        } else if (form.category === "services") {
            if (mode !== "negotiable" && mode !== "on_request" && !(strictPrice(cf.rate) && Number(strictPrice(cf.rate)) > 0)) {
                errors.cf_rate = tr("أدخل الأجر أو اختر قابل للتفاوض");
            }
        } else if (form.category && ["fixed", "negotiable"].includes(mode)
            && !(strictPrice(form.price) && Number(strictPrice(form.price)) > 0)) {
            // Empty price is never silently negotiable (closure item 5).
            errors.price = tr("أدخل السعر أو اختر عند التواصل");
        }
        // Taxonomy required: every missing field gets its own inline
        // error. Edit is exempt only for fields unchanged from the
        // stored listing (quality warning instead, item 20).
        const warnings = [];
        if (cat && form.category !== "auctions" && cf.is_story !== true) {
            const missing = missingRequiredFields(cat, form.subcategory, cf,
                ["post_type", "negotiable", "min_increment", "starting_bid", "end_date"]);
            for (const f of missing) {
                const unchanged = editId && isObj(originalCfRef.current)
                    && String(originalCfRef.current[f.key] != null ? originalCfRef.current[f.key] : "") === String(cf[f.key] != null ? cf[f.key] : "");
                if (unchanged) warnings.push(pickLabel(f));
                else errors[`cf_${f.key}`] = `${tr("حقل مطلوب:")} ${pickLabel(f)}`;
            }
        }
        setQualityWarnings(warnings);
        if (form.show_phone && form.contact_phone_source === "custom") {
            const digits = form.contact_phone.replace(/\D/g, "");
            if (digits.length < 6 || digits.length > 15) {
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
            && !(form.defects_declaration && form.defects_declaration.status));
        const declErr = declarationError(form.defects_declaration,
            declRequired && !legacyGrandfathered);
        if (declErr) errors.disclosure = tr(declErr);
        return errors;
    };
    const focusFirstError = (errorsArg) => {
        const errors = cleanFieldErrors(errorsArg);
        const order = ["category", "intent", "subcategory", "price", "title",
            "description", "city", "disclosure", "media", "contact_phone"];
        const key = order.find((k) => errors[k])
            || Object.keys(errors).find((k) => k.startsWith("cf_"));
        if (!key) return;
        // Jump to the wizard step that holds the field.
        const cfKey = key.startsWith("cf_") ? key.slice(3) : "";
        const cfDef = cfKey && cat
            ? visibleFields(cat, form.subcategory, form.custom_fields)
                .find((f) => f.key === cfKey) : null;
        const stepForKey = { media: 0, category: 1, intent: 1,
            subcategory: 1, price: 3, city: 3, title: 4,
            description: 4, disclosure: 4, contact_phone: 5 }[key]
            ?? (cfDef ? { identity: 2, specs: 2, price: 3 }[
                stepPartForField(cfDef)] ?? 2 : 2);
        setWizardStep(stepForKey);
        if (["category", "intent", "subcategory"].includes(key)) setCategoryOpen(true);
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
            try {
                const el = testid && typeof document !== "undefined" ? document.querySelector(`[data-testid="${testid}"]`) : null;
                if (el) {
                    el.scrollIntoView({ behavior: "smooth", block: "center" });
                    if (typeof el.focus === "function") el.focus({ preventScroll: true });
                }
            } catch (_) {}
        }, 80);
    };
    const readiness = (() => {
        const cf = form.custom_fields;
        const mode = priceModeOf(form);
        const items = [
            { key: "category", label: tr("الفئة"), done: !!form.category },
            { key: "title", label: t("title"), done: form.title.trim().length >= 4 },
            { key: "description", label: t("description"), optional: true, done: form.description.trim().length >= 5 },
            { key: "city", label: tr("المدينة"), done: !!form.city },
        ];
        if (["jobs", "services"].includes(form.category)) {
            items.push({ key: "intent", label: tr("نية النشر"), done: !!cf.post_type });
        }
        if (isAuction) {
            items.push({ key: "price", label: tr("سعر البداية"), done: strictPrice(form.price) !== "" && Number(strictPrice(form.price)) > 0 });
        } else if (form.category === "jobs") {
            items.push({ key: "price", label: tr("الراتب"), optional: true,
                done: (strictPrice(cf.salary_min) && Number(strictPrice(cf.salary_min)) > 0) || (strictPrice(cf.salary_max) && Number(strictPrice(cf.salary_max)) > 0) });
        } else if (form.category === "services") {
            items.push({ key: "price", label: tr("الأجر"), optional: true,
                done: (strictPrice(cf.rate) && Number(strictPrice(cf.rate)) > 0) || mode === "negotiable" });
        } else if (form.category) {
            items.push({ key: "price", label: t("price"),
                done: mode === "free" || mode === "on_request" || (strictPrice(form.price) && Number(strictPrice(form.price)) > 0) });
        }
        if (cat && form.category !== "auctions" && cf.is_story !== true) {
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
            done: form.images.length + form.videos.length > 0, optional: true });
        items.push({ key: "descriptive_title", label: tr("عنوان وصفي"),
            done: form.title.trim().length >= 12, optional: true });
        items.push({ key: "contact", label: tr("وسيلة التواصل"), optional: true,
            done: !form.show_phone || form.contact_phone_source === "account"
                || form.contact_phone.replace(/\D/g, "").length >= 6 });
        return items;
    })();

    const buildDraftPayload = (snapshotForm, snapshotStep) => {
        const f = cleanForm(snapshotForm || formRef.current || form);
        const submitFields = cleanCfForm(f.custom_fields, true);
        const format = submitFields.is_story === true ? "story"
            : (submitFields.is_auction === true || f.category === "auctions") ? "auction" : "standard";
        if (format === "auction") {
            if (strictPrice(f.price)) submitFields.starting_bid = Number(strictPrice(f.price));
            else delete submitFields.starting_bid;
            delete submitFields.starting_price;
            if (strictPrice(submitFields.min_increment)) submitFields.bid_increment = Number(strictPrice(submitFields.min_increment));
            for (const k of ["min_increment","buy_now_price","reserve_price"]) { if (k in submitFields) { if (strictPrice(submitFields[k])) submitFields[k] = Number(strictPrice(submitFields[k])); else delete submitFields[k]; } }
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
            if (f.title.trim()) submitFields.job_title = f.title.trim();
            if (country && country.currency) submitFields.salary_currency = country.currency;
            for (const k of ["salary_min","salary_max"]) { if (k in submitFields) { if (strictPrice(submitFields[k])) submitFields[k] = Number(strictPrice(submitFields[k])); else delete submitFields[k]; } }
        }
        delete submitFields.salary_range;
        delete submitFields.expected_salary;
        delete submitFields.requirements;
        if (submitFields.pricing_type === "negotiable") {
            submitFields.price_mode = "negotiable";
            delete submitFields.pricing_type;
        }
        const mode = priceModeOf(f);
        if ("rate" in submitFields) { if (strictPrice(submitFields.rate)) submitFields.rate = Number(strictPrice(submitFields.rate)); else delete submitFields.rate; }
        const price = mode === "free" ? 0
            : mode === "on_request" ? null
            : (strictPrice(f.price) ? Number(strictPrice(f.price)) : null);
        return {
            title: f.title, description: f.description,
            price, currency: (country && country.currency) || f.currency || undefined,
            category: f.category, subcategory: f.subcategory,
            custom_fields: submitFields,
            images: f.images, videos: f.videos,
            video_captions: (f.video_captions || []).slice(0, 5),
            ...selectionToIds(f.location),
            ...(Object.keys(f.location).length
                ? selectionNames(f.location) : { city: f.city, district: f.district }),
            lat: f.lat, lng: f.lng,
            show_phone: f.show_phone,
            contact_phone: f.contact_phone_source === "custom" ? f.contact_phone : "",
            contact_phone_source: f.contact_phone_source,
            post_type: safeKey(f.custom_fields.post_type) || null,
            defects_declaration: f.defects_declaration,
            listing_mode: f.listing_mode,
            barter: f.listing_mode === "barter" ? f.barter : null,
            giveaway: mode === "free" && f.giveaway ? f.giveaway : null,
            rental_terms: f.listing_mode === "rental" ? f.rental_terms : null,
            short_video: f.short_video && f.short_video.enabled ? f.short_video : null,
            min_offer_amount: f.listing_mode === "standard" && strictPrice(f.min_offer_amount)
                ? Number(strictPrice(f.min_offer_amount)) : null,
            min_offer_visibility: f.min_offer_visibility,
            listing_format: format,
            step: String(snapshotStep === 2 || stepRef.current === 2 ? 2 : 1),
            ai_state: {
                publish_key: safeStr(publishKeyRef.current, 128) || null,
                ai_review: cleanAiReview(aiReviewRef.current),
                web: {
                    contact_phone: f.contact_phone,
                    contact_phone_source: f.contact_phone_source,
                    location: f.location,
                    wizard_step: wizardRef.current, wizard_steps: 6,
                },
            },
        };
    };

    // Serialized autosave chain: concurrent PUTs against the same
    // base_version are impossible; each run reads the latest refs.
    const persistDraft = (optsArg = {}) => {
        const opts = isObj(optsArg) ? { createEvenIfEmpty: optsArg.createEvenIfEmpty === true, force: optsArg.force === true, throwOnError: optsArg.throwOnError === true } : {};
        const run = async () => {
            const currentForm = cleanForm(formRef.current);
            if (!user || !user.id) return null;
            const existingMeta = cleanDraftMeta(draftMetaRef.current);
            if (!existingMeta && !isMeaningfulDraft(currentForm)
                && !opts.createEvenIfEmpty) return null;
            if (draftState === "conflict" && !opts.force) return null;
            const payload = buildDraftPayload(currentForm, stepRef.current);
            const serialized = JSON.stringify(payload);
            // Hash skip: step/blur/unmount flushes and the 5s
            // debounce all funnel here; an unchanged payload is
            // never re-PUT (mobile lastSavedRef parity).
            if (existingMeta && !opts.force && !opts.createEvenIfEmpty
                && serialized === lastSavedDraftHashRef.current) {
                draftDirtyRef.current = false;
                return existingMeta;
            }
            setDraftState("saving");
            try {
                let meta = existingMeta;
                if (!meta) {
                    const { data } = await api.post("/users/me/listing-drafts", {
                        kind: editId ? "edit" : "create",
                        listing_id: editId || undefined,
                        country_code: activeCountryCode || undefined,
                        payload,
                    });
                    meta = cleanDraftMeta(data); if (!meta) throw new Error("bad draft meta");
                } else {
                    const { data } = await api.put(`/users/me/listing-drafts/${meta.id}`, {
                        payload,
                        base_version: meta.version,
                        force: opts.force,
                        country_code: activeCountryCode || undefined,
                    });
                    meta = { id: meta.id, version: safeInt(isObj(data) ? data.version : 0, 1000000) };
                }
                draftMetaRef.current = meta;
                setDraftMeta(meta);
                lastSavedDraftHashRef.current = serialized;
                setDraftState("saved");
                draftDirtyRef.current = false;
                funnel("draft_saved", currentForm.category);
                return meta;
            } catch (e) {
                const conflictDraft = e && e.response && e.response.status === 409 && isObj(e.response.data) && isObj(e.response.data.detail) ? cleanDraft(e.response.data.detail.draft) : null;
                if (conflictDraft) {
                    setDraftConflict(conflictDraft);
                    setDraftState("conflict");
                } else {
                    setDraftState("error");
                    // S21: transient failure queues a coalesced
                    // draft_save in the global outbox (newest snapshot
                    // wins) so closing the page cannot strand edits.
                    const status = e && e.response ? e.response.status : null;
                    if (!status || status >= 500 || status === 408 || status === 429) {
                        enqueueSyncTask({
                            kind: "draft_save",
                            lane: `draft:${localDraftKey || "create"}`,
                            payload: {
                                draft_id: existingMeta ? existingMeta.id : null,
                                base_version: existingMeta ? existingMeta.version : null,
                                kind: editId ? "edit" : "create",
                                listing_id: editId || null,
                                country_code: activeCountryCode || null,
                                draft_payload: payload,
                                local_draft_key: localDraftKey,
                            },
                        }).catch(() => {});
                    }
                    if (opts.throwOnError) throw e;
                }
                return null;
            }
        };
        const chain = isObj(saveChainRef.current) || typeof saveChainRef.current === "object" ? saveChainRef.current : Promise.resolve(); saveChainRef.current = Promise.resolve(chain).then(run, run);
        return saveChainRef.current;
    };

    const submit = async () => {
        if (!claimAction("submit")) return;
        try { return await submitClaimed(); } finally { releaseAction("submit"); }
    };
    const submitClaimed = async () => {
        setSubmitAttempted(true);
        setErr("");
        setAttempted(true);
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
                if (user && user.id) localStorage.setItem(
                    `hp_last_contact:${user.id}:${activeCountryCode || "SA"}`,
                    JSON.stringify({
                    show_phone: form.show_phone,
                    contact_phone_source: form.contact_phone_source,
                    contact_phone: form.contact_phone,
                    }));
            } catch (_) { /* storage unavailable */ }
            if (!safeStr(publishKeyRef.current, 128)) publishKeyRef.current = makeClientId("web");
            const meta = await persistDraft({ createEvenIfEmpty: true, throwOnError: true });
            if (!meta || !meta.id) throw new Error(tr("تعذر حفظ المسودة"));
            const idKind = identifierKindFor(form.category);
            const idValue = identifierValue.trim();
            const auctionTerms = buildAuctionTerms(form);
            const { data } = await api.post(`/users/me/listing-drafts/${meta.id}/publish`, {
                idempotency_key: publishKeyRef.current,
                ...(auctionTerms ? { auction: auctionTerms } : {}),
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
            const listingId = safeId(isObj(data) ? data.listing_id : null);
            if (!listingId) throw new Error(tr("فشل النشر"));
            nav(`/listing/${listingId}`);
        } catch (e) {
            const conflictDraft = e && e.response && e.response.status === 409 && isObj(e.response.data) && isObj(e.response.data.detail) ? cleanDraft(e.response.data.detail.draft) : null;
            if (conflictDraft) {
                setDraftConflict(conflictDraft);
                setDraftState("conflict");
            }
            // S21: offline/weak publish queues behind the draft_save
            // in the same lane, same idempotency key — reconnect
            // publishes exactly once without reopening this page.
            const pubStatus = e && e.response ? e.response.status : null;
            if (!conflictDraft && (!pubStatus || pubStatus >= 500 || pubStatus === 408 || pubStatus === 429)
                && safeStr(publishKeyRef.current, 128)) {
                const metaNow = cleanDraftMeta(draftMetaRef.current);
                const queued = await enqueueSyncTask({
                    kind: "publish",
                    lane: `draft:${localDraftKey || "create"}`,
                    idempotency_key: publishKeyRef.current,
                    payload: {
                        draft_id: metaNow ? metaNow.id : null,
                        local_draft_key: localDraftKey,
                        defects_declaration: form.defects_declaration || null,
                    },
                }).catch(() => null);
                if (queued && queued.ok) {
                    setErr(tr("حُفظ على الجهاز وسيُرسل عند عودة الاتصال"));
                    return;
                }
            }
            setErr(errorDetail(e, safeStr(e && e.message, 500) || tr("فشل النشر")));
        } finally { setBusy(false); }
    };

    // Local snapshot immediately + server autosave debounced 5s
    // (was 800ms: a PUT per typing pause). Step change, window
    // blur/hide and unmount flush immediately; the payload hash
    // skip in persistDraft makes every redundant flush free.
    const autosaveUserId = user && user.id ? user.id : null;
    useEffect(() => {
        if (!autosaveUserId || hydratedRef.current !== true || !localDraftKey) return;
        if (!isMeaningfulDraft(form) && !cleanDraftMeta(draftMetaRef.current)) return;
        const tid = setTimeout(() => {
            try {
                localStorage.setItem(localDraftKey, JSON.stringify({
                    form: { ...form, custom_fields: cleanCfForm(form.custom_fields, true) },
                    step, wizardStep, wizardSteps: 6, meta: cleanDraftMeta(draftMetaRef.current),
                    publishKey: safeStr(publishKeyRef.current, 128) || null, aiReview: cleanAiReview(aiReviewRef.current),
                }));
            } catch (_) { setDraftState("error"); }
        }, 250);
        return () => clearTimeout(tid);
    }, [form, step, wizardStep, autosaveUserId, localDraftKey]);
    persistDraftRef.current = persistDraft;
    useEffect(() => {
        if (!user || !user.id || hydratedRef.current !== true || busy) return;
        if (draftState === "conflict" || autosaveSuppressedRef.current) return;
        if (!cleanDraftMeta(draftMetaRef.current) && !isMeaningfulDraft(form)) return;
        draftDirtyRef.current = true;
        const tid = setTimeout(() => { persistDraft(); }, 5000);
        return () => clearTimeout(tid);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [form, step, wizardStep]);
    const prevDraftStepRef = useRef(null);
    useEffect(() => {
        const prev = prevDraftStepRef.current;
        prevDraftStepRef.current = `${step}:${wizardStep}`;
        if (prev === null || prev === `${step}:${wizardStep}`) return;
        if (hydratedRef.current === true && draftDirtyRef.current
            && !autosaveSuppressedRef.current) {
            persistDraftRef.current?.();
        }
    }, [step, wizardStep]);
    useEffect(() => {
        const flush = () => {
            if (hydratedRef.current === true && draftDirtyRef.current
                && !autosaveSuppressedRef.current) {
                persistDraftRef.current?.();
            }
        };
        const onVisibility = () => { if (document.hidden) flush(); };
        window.addEventListener("blur", flush);
        document.addEventListener("visibilitychange", onVisibility);
        return () => {
            window.removeEventListener("blur", flush);
            document.removeEventListener("visibilitychange", onVisibility);
            flush(); // unmount: never strand the last edits
        };
    }, []);

    // Draft list for the resume banner (stage 1, create flow only).
    useEffect(() => {
        if (!user || editId) return;
        api.get("/users/me/listing-drafts")
            .then(({ data }) => setDrafts(cleanDrafts(isObj(data) ? data.drafts : []).filter((d) => d.kind === "create" && (!d.country_code || !activeCountryCode || d.country_code === activeCountryCode || d.id === resumeDraftId))))
            .catch(() => setDrafts([]));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user, activeCountryCode]);

    const applyDraft = (draftArg, baseForm) => {
        const draft = cleanDraft(draftArg);
        if (!draft) return;
        if (draft.country_code && activeCountryCode && draft.country_code !== activeCountryCode && !editId) return;
        const web = draft.ai_state.web;
        setForm((f) => cleanForm({
            ...cleanForm(baseForm || f),
            category: draft.category, subcategory: draft.subcategory,
            title: draft.title, description: draft.description,
            price: draft.price != null ? String(draft.price) : "",
            currency: draft.currency || f.currency,
            custom_fields: draft.custom_fields,
            images: draft.images, videos: draft.videos,
            video_captions: draft.video_captions || [],
            city: draft.city, district: draft.district,
            location: web.location, lat: draft.lat, lng: draft.lng,
            defects_declaration: draft.defects_declaration || f.defects_declaration,
            listing_mode: draft.listing_mode,
            barter: draft.barter || f.barter,
            rental_terms: draft.rental_terms || f.rental_terms,
            short_video: draft.short_video || f.short_video,
            min_offer_amount: draft.min_offer_amount !== "" && draft.min_offer_amount != null ? draft.min_offer_amount : f.min_offer_amount,
            min_offer_visibility: draft.min_offer_visibility,
            show_phone: draft.show_phone,
            contact_phone: web.contact_phone,
            contact_phone_source: web.contact_phone_source,
        }));
        const meta = { id: draft.id, version: draft.version };
        setDraftMeta(meta); draftMetaRef.current = meta;
        publishKeyRef.current = draft.ai_state.publish_key || publishKeyRef.current;
        if (draft.ai_state.ai_review) setAiReview(draft.ai_state.ai_review);
        setDraftConflict(null);
        setDraftState("saved");
        if (web.wizard_step != null) setWizardStep(web.wizard_step);
        else if (draft.category) setWizardStep(2);
        funnel("draft_resumed", draft.category);
        if (!Object.keys(web.location).length) {
            const storedId = draft.location_id || draft.district_id || draft.city_id || draft.region_id;
            const cc = draft.country_code || activeCountryCode || "SA";
            const preselect = storedId
                ? fetchSelectionById(storedId, cc, lang)
                : resolveLegacySelection(cc, draft.city, draft.district, lang);
            preselect.then((selection) => {
                if (selection && Object.keys(selection).length) {
                    setForm((f) => ({ ...f, location: cleanSelection(selection) }));
                }
            }).catch(() => {});
        }
        setStep(2);
    };

    const resumeDraftDoneRef = useRef("");
    useEffect(() => {
        if (!resumeDraftId || editId || resumeDraftDoneRef.current === resumeDraftId) return;
        const target = drafts.find((d) => d.id === resumeDraftId);
        if (!target) return;
        resumeDraftDoneRef.current = resumeDraftId;
        applyDraft(target);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [drafts, resumeDraftId, editId]);

    const discardDraft = async (draft) => {
        const clean = cleanDraft(draft);
        if (!clean || !claimAction(`discard-draft:${clean.id}`)) return;
        try {
            await api.delete(`/users/me/listing-drafts/${clean.id}`);
            setDrafts((ds) => cleanDrafts(ds).filter((d) => d.id !== clean.id));
            const meta = cleanDraftMeta(draftMetaRef.current);
            if (meta && meta.id === clean.id) {
                setDraftMeta(null); draftMetaRef.current = null;
            }
            toast.success(tr("تم حذف المسودة"));
        } catch (_) { toast.error(tr("تعذر حذف المسودة")); }
        finally { releaseAction(`discard-draft:${clean.id}`); }
    };

    // Discard the CURRENT draft (stage 2, with confirm): create flow
    // resets to a blank form; edit flow reverts to the live listing.
    const discardCurrentDraft = async () => {
        if (!claimAction("discard-current")) return;
        try { return await discardCurrentDraftClaimed(); } finally { releaseAction("discard-current"); }
    };
    const discardCurrentDraftClaimed = async () => {
        if (!await confirmDialog(tr("هل تريد حذف المسودة الحالية نهائيًا؟"))) return;
        const meta = cleanDraftMeta(draftMetaRef.current);
        const id = meta ? meta.id : null;
        try { if (id) await api.delete(`/users/me/listing-drafts/${id}`); } catch (_) {}
        try { if (localDraftKey) localStorage.removeItem(localDraftKey); } catch (_) {}
        setDraftMeta(null); draftMetaRef.current = null;
        setDraftConflict(null); setDraftState("");
        // The form reset below must not autosave/flush a fresh
        // draft of the just-discarded content.
        autosaveSuppressedRef.current = true;
        draftDirtyRef.current = false;
        lastSavedDraftHashRef.current = "";
        setTimeout(() => { autosaveSuppressedRef.current = false; }, 0);
        publishKeyRef.current = null; setAiReview(null);
        setFieldErrors({}); setAttempted(false); setTouched([]);
        if (editId && listingFormRef.current) {
            setForm(cleanForm(listingFormRef.current));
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
        if (!draftConflict || !claimAction("resolve-conflict")) return;
        try {
            if (keepMine !== true) { applyDraft(draftConflict); return; }
            setDraftState("");
            await persistDraft({ force: true });
            setDraftConflict(null);
        } finally { releaseAction("resolve-conflict"); }
    };

    // Transparent market range from similar active listings in the SAME
    // country (narrowed by subcategory/brand/model). Shown as a range
    // with sample size; the typed price is never overwritten — applying
    // the median is an explicit tap.
    const fetchPriceHint = async () => {
        if (!form.category || !claimAction("price-hint")) return;
        setPriceHintBusy(true);
        try {
            // Valuation (batch 2): suggest-price gives the narrow
            // range; POST /valuation adds expected days-to-sell from
            // real sold listings. Either failing never blocks posting.
            const [hintResult, valuationResult] = await Promise.allSettled([
                api.post("/listings/suggest-price", {
                    category: form.category,
                    subcategory: form.subcategory || undefined,
                    custom_fields: cleanCfForm(form.custom_fields, true),
                    country_code: activeCountryCode || undefined,
                    city: form.city || undefined,
                    title: form.title || undefined,
                }),
                api.post("/valuation", {
                    category: form.category,
                    subcategory: form.subcategory || undefined,
                    custom_fields: cleanCfForm(form.custom_fields, true),
                    country_code: activeCountryCode || undefined,
                    city: form.city || undefined,
                }),
            ]);
            setPriceHint(hintResult.status === "fulfilled" ? cleanPriceHint(hintResult.value.data) : null);
            const daysRaw = valuationResult.status === "fulfilled" && isObj(valuationResult.value.data) ? valuationResult.value.data.expected_days_to_sell : null;
            const days = isObj(daysRaw) ? safeInt(daysRaw.median_days, 3650) : safeInt(daysRaw, 3650);
            setValuationDays(days || null);
        } catch (_) { setPriceHint(null); setValuationDays(null); }
        finally { setPriceHintBusy(false); releaseAction("price-hint"); }
    };

    // Automatic debounced market hint (item 17): refetches when the
    // comparison keys change; never overwrites the typed price.
    const priceHintKey = JSON.stringify({
        c: form.category, s: form.subcategory,
        b: safeStr(form.custom_fields.brand, 100), m: safeStr(form.custom_fields.model, 100),
        y: safeStr(form.custom_fields.year, 20), cond: safeStr(form.custom_fields.condition, 100),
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
    const [rawAiBusy, setAiBusy] = useState(false);
    const [rawEditCountry, setEditCountry] = useState(null);
    const pinManualRef = useRef(false);
    const [rawGeoBusy, setGeoBusy] = useState(false);
    const [rawGeoMsg, setGeoMsg] = useState("");
    const aiBusy = rawAiBusy === true;
    const editCountry = safeCountry(rawEditCountry) || null;
    const geoBusy = rawGeoBusy === true;
    const geoMsg = safeStr(rawGeoMsg, 500);

    // Try to auto-fill the cascading location picker from the user's GPS.
    // Primary: hit our Geonames-backed /locations/locate (returns full path).
    // Fallback: legacy /geo/reverse (city/district strings only).
    const geoLocateAndFill = () => {
        if (rawGeoBusy === true || !claimAction("geo")) return;
        if (typeof navigator === "undefined" || !navigator.geolocation) { releaseAction("geo"); setGeoMsg(tr("المتصفح لا يدعم تحديد الموقع")); return; }
        setGeoBusy(true); setGeoMsg("");
        navigator.geolocation.getCurrentPosition(
            async (pos) => {
                const lat = safeLat(pos && pos.coords && pos.coords.latitude);
                const lng = safeLng(pos && pos.coords && pos.coords.longitude);
                if (lat == null || lng == null) { setGeoBusy(false); releaseAction("geo"); setGeoMsg(tr("تعذّر الوصول للموقع. تأكد من تفعيل GPS.")); return; }
                // 1) Try Geonames cascading reverse-geocode.
                try {
                    const { data } = await api.get("/locations/locate", {
                        params: { lat, lng, country: activeCountryCode || "SA", lang },
                    });
                    const sel = cleanSelection(isObj(data) ? data.selection : {});
                    const leaf = sel.city || sel.adm3 || sel.adm2 || sel.adm1;
                    if (leaf) {
                        pinManualRef.current = true;
                        setForm((f) => ({
                            ...f,
                            lat, lng,
                            location: sel,
                            ...selectionNames(sel),
                        }));
                        setGeoMsg(`${tr("تم اقتراح:")} ${safeStr(leaf.name, 200)} ${tr("(يمكنك تغييرها)")}`);
                        setGeoBusy(false); releaseAction("geo");
                        return;
                    }
                } catch (_) { /* fall through to legacy reverse */ }
                // 2) Legacy fallback.
                try {
                    const { data } = await api.get("/geo/reverse", { params: { lat, lng, lang: "ar" } });
                    if (isObj(data) && data.out_of_area === true) {
                        setGeoMsg(tr("موقعك خارج المنطقة المدعومة (الخليج + مصر). يرجى اختيار المدينة يدوياً."));
                    } else if (!isObj(data) || !safeStr(data.city, 200)) {
                        setGeoMsg(tr("تعذّر تحديد المدينة من موقعك. اختر يدوياً من القائمة."));
                    } else {
                        pinManualRef.current = true;
                        setForm((f) => ({
                            ...f,
                            lat, lng,
                            location: {},
                            city: safeStr(data.city, 200),
                            district: safeStr(data.district, 200),
                        }));
                        setGeoMsg(`${tr("تم اقتراح:")} ${safeStr(data.city, 200)}${safeStr(data.district, 200) ? " — " + safeStr(data.district, 200) : ""} ${tr("(يمكنك تغييرها)")}`);
                    }
                } catch (_) {
                    setGeoMsg(tr("تعذّر الاتصال بخدمة الموقع. حاول لاحقاً."));
                } finally { setGeoBusy(false); releaseAction("geo"); }
            },
            (err) => {
                setGeoBusy(false); releaseAction("geo");
                const msg = err && err.code === 1
                    ? tr("رفضت الإذن للوصول للموقع. فعّل الموقع من إعدادات المتصفح ثم حاول مرة أخرى.")
                    : tr("تعذّر الوصول للموقع. تأكد من تفعيل GPS.");
                setGeoMsg(msg);
            },
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
        );
    };

    // S16: privacy disclosure is shown under the AI buttons; the
    // compressed EXIF-stripped copy (never the original) is what
    // reaches the provider, under the unified 1600px/2MiB contract.
    // No provider / quota exhausted / provider failure keeps the
    // photo attached and the manual flow complete and free.
    const aiManualNotice = (data) => {
        const reason = isObj(data) ? safeStr(data.reason, 80) : "";
        return reason === "quota_exceeded"
            ? tr("انتهت حصة الذكاء الاصطناعي اليوم — أكمل النشر يدويًا مجانًا")
            : tr("الذكاء الاصطناعي غير متاح حاليًا — أكمل النشر يدويًا مجانًا");
    };
    // U-038: the server stops the send (422) when its face/plate
    // heuristic finds regions, before any provider call. Warn with
    // the counts and resend the SAME payload (same idempotency key;
    // the gate runs before the quota ledger) only on explicit ack.
    // Declining rethrows into the caller's manual fallback: the
    // photo stays attached and posting stays complete and free.
    const postAutofillWithPrivacyAck = async (payload) => {
        try {
            return await api.post("/ai/listing-autofill", payload);
        } catch (e) {
            const regions = privacyRegionsOf(e);
            if (!regions) throw e;
            const msg = `${tr("قد تحتوي الصورة على وجه أو لوحة سيارة. إن أرسلتها للتحليل فقد تصل هذه المناطق إلى مزود الذكاء الاصطناعي الخارجي. يمكنك طمسها أو قصها أولًا، أو الإكمال يدويًا مجانًا دون إرسال.")} (${tr("وجوه محتملة")}: ${regions.faces}، ${tr("لوحات محتملة")}: ${regions.plates})`;
            let ok = false;
            try {
                ok = await rawConfirmDialog(msg, {
                    confirmLabel: tr("أفهم، أكمل"),
                    cancelLabel: tr("إلغاء"),
                }) === true;
            } catch (_) { ok = false; }
            if (!ok) throw e;
            return api.post("/ai/listing-autofill",
                { ...payload, privacy_ack: true });
        }
    };
    const sellWithAI = async (file) => {
        if (!file || typeof file !== "object" || !(typeof file.size === "number" && Number.isFinite(file.size) && file.size > 0)) return;
        if (typeof file.type === "string" && file.type && !file.type.startsWith("image/")) { toast.error(tr("فشل تحليل الصورة بالذكاء الاصطناعي")); return; }
        if (file.size > 15 * 1024 * 1024) { toast.error(tr("الصورة أكبر من 15 ميجابايت")); return; }
        if (!claimAction("ai-image")) return;
        setAiBusy(true); setErr("");
        try {
            const { file: compressed, thumbFile, width, height, dhash, quality } =
                await compressImageFile(file);
            if (!compressed) throw new Error(tr("تعذر قراءة الصورة، جرّب صورة أخرى"));
            if (compressed.size > 2 * 1024 * 1024) {
                toast.error(tr("حجم الصورة كبير جداً (الحد الأقصى 8MB)"));
                return;
            }
            const out = await signedUpload({
                file: compressed, kind: "image", scope: "listing",
                thumbFile, width, height, dhash,
            });
            const dataUrl = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => { const v = reader.result; if (typeof v === "string" && v.startsWith("data:image/")) resolve(v); else reject(new Error("bad image")); };
                reader.onerror = reject;
                reader.readAsDataURL(compressed);
            });
            let data = null;
            try {
                ({ data } = await postAutofillWithPrivacyAck({
                    image_base64: dataUrl,
                    image_quality: quality ? { ...quality, dhash } : { dhash },
                    idempotency_key: makeClientId("ai"),
                    lang: safeLang(lang) || undefined,
                    category_key: form.category || undefined,
                    subcategory_key: form.subcategory || undefined,
                }));
            } catch (e) {
                // 429 quota / 502 provider: photo stays, manual flow.
                setForm((f) => ({ ...f, images: cleanMedia([out.url, ...f.images]) }));
                setStep(2);
                toast.error(aiManualNotice(e && e.response && e.response.data));
                return;
            }
            setForm((f) => ({ ...f, images: cleanMedia([out.url, ...f.images]) }));
            if (!isObj(data) || data.configured !== true) {
                setAiReview(null);
                setStep(2);
                toast.error(aiManualNotice(data));
                return;
            }
            const warnings = isObj(data.image_quality) && Array.isArray(data.image_quality.warnings)
                ? data.image_quality.warnings : [];
            if (warnings.length) {
                toast.error(tr("الصورة ضبابية أو مظلمة — جرّب صورة أوضح"));
            }
            setAiReview(cleanAiReview(data));
            setStep(2);
            toast.success(tr("اقتراحات الذكاء الاصطناعي"));
        } catch (e) {
            setErr(errorDetail(e, tr("فشل تحليل الصورة بالذكاء الاصطناعي")));
        } finally { setAiBusy(false); releaseAction("ai-image"); }
    };


    // Extract still frames from a local video file (batch 5: AI video listing).
    // Frames are grabbed client-side and fed to the existing image autofill —
    // no server-side ffmpeg needed, and the video itself still uploads to
    // Cloudinary through the normal path and stays attached to the listing.
    const extractVideoFrames = (file, fractionsArg = [0.25, 0.5, 0.75]) => new Promise((resolve, reject) => {
        const fractions = (Array.isArray(fractionsArg) ? fractionsArg : []).filter((x) => typeof x === "number" && Number.isFinite(x) && x > 0 && x < 1).slice(0, 5);
        if (!file || typeof file !== "object" || !fractions.length || typeof document === "undefined") { reject(new Error("video load failed")); return; }
        const url = URL.createObjectURL(file);
        const video = document.createElement("video");
        video.muted = true; video.playsInline = true; video.preload = "auto";
        const frames = [];
        const cleanup = () => URL.revokeObjectURL(url);
        video.onerror = () => { cleanup(); reject(new Error("video load failed")); };
        video.onloadedmetadata = async () => {
            try {
                const vw = Number.isFinite(video.videoWidth) && video.videoWidth > 0 ? Math.min(video.videoWidth, 4096) : 1024;
                const vh = Number.isFinite(video.videoHeight) && video.videoHeight > 0 ? Math.min(video.videoHeight, 4096) : 768;
                const scale = Math.min(1, 1024 / vw);
                const canvas = document.createElement("canvas");
                canvas.width = Math.max(1, Math.round(vw * scale));
                canvas.height = Math.max(1, Math.round(vh * scale));
                const ctx = canvas.getContext("2d");
                if (!ctx) throw new Error("canvas");
                for (const frac of fractions) {
                    await new Promise((res) => {
                        const onSeeked = () => { video.removeEventListener("seeked", onSeeked); res(); };
                        video.addEventListener("seeked", onSeeked);
                        video.currentTime = Math.max(0.1, (Number.isFinite(video.duration) && video.duration > 0 ? Math.min(video.duration, 3600) : 1) * frac);
                    });
                    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                    const frame = canvas.toDataURL("image/jpeg", 0.85); if (typeof frame === "string" && frame.startsWith("data:image/") && frame.length <= 3000000) frames.push(frame);
                }
                cleanup(); resolve(frames);
            } catch (e) { cleanup(); reject(e); }
        };
        video.src = url;
    });

    const sellWithAIVideo = async (file) => {
        if (!file || typeof file !== "object" || !(typeof file.size === "number" && Number.isFinite(file.size) && file.size > 0)) return;
        if (typeof file.type === "string" && file.type && !file.type.startsWith("video/")) { toast.error(tr("فشل تحليل الفيديو بالذكاء الاصطناعي")); return; }
        if (file.size > 60 * 1024 * 1024) { toast.error(tr("حجم الفيديو كبير جداً (الحد الأقصى 60MB)")); return; }
        if (!claimAction("ai-video")) return;
        setAiBusy(true); setErr("");
        try {
            const frames = await extractVideoFrames(file);
            if (!frames.length) throw new Error("no frames");
            // One frame, one provider call: pick the middle frame
            // (most representative); retries never multiply cost.
            const frame = frames[1] || frames[0];
            let data = null;
            try {
                ({ data } = await postAutofillWithPrivacyAck({
                    image_base64: frame,
                    idempotency_key: makeClientId("ai"),
                    lang: safeLang(lang) || undefined,
                    category_key: form.category || undefined,
                    subcategory_key: form.subcategory || undefined,
                }));
            } catch (_) { data = null; }
            const videoUrl = await uploadVideo(file, () => {});
            let coverUrl = null;
            try {
                const blob = await (await fetch(frame)).blob();
                coverUrl = await uploadImage(new File([blob], "video-cover.jpg", { type: "image/jpeg" }));
            } catch (_) { /* cover is best-effort */ }
            setForm((f) => ({
                ...f,
                videos: safeUrl(videoUrl) ? cleanMedia([safeUrl(videoUrl), ...f.videos]) : f.videos,
                images: safeUrl(coverUrl) ? cleanMedia([safeUrl(coverUrl), ...f.images]) : f.images,
            }));
            if (!isObj(data) || data.configured !== true) {
                setAiReview(null);
                setStep(2);
                toast.error(aiManualNotice(data));
                return;
            }
            setAiReview(cleanAiReview(data));
            setStep(2);
            toast.success(tr("اقتراحات الذكاء الاصطناعي"));
        } catch (e) {
            setErr(errorDetail(e, tr("فشل تحليل الفيديو بالذكاء الاصطناعي")));
        } finally { setAiBusy(false); releaseAction("ai-video"); }
    };

    // Phase 3 (3F): AI diff review. Each chip applies only on tap; the
    // current typed value is shown next to the suggestion so a replace
    // is always an explicit choice.
    const aiFieldLabel = (key) => {
        const safeK = safeKey(key);
        const reviewCat = aiReview ? safeCategories.find((c) => c.key === aiReview.category_key) : null;
        const field = (cat ? cat.fields : []).find((f) => f.key === safeK)
            || (reviewCat ? reviewCat.fields : []).find((f) => f.key === safeK);
        return field ? pickLabel(field) : safeK;
    };
    const aiValueLabel = (key, value) => {
        const field = (cat ? cat.fields : []).find((f) => f.key === safeKey(key));
        const details = field && Array.isArray(field.options_detail) ? field.options_detail : [];
        const one = (v) => {
            const detail = details.find((d) => isObj(d) && String(d.key) === String(v));
            return detail ? safeStr(detail.label || detail.label_ar || v, 300) : safeStr(v, 500);
        };
        return Array.isArray(value) ? value.slice(0, 20).map(one).join(", ") : one(value);
    };
    const rejectAiSuggestion = (chipIdArg) => {
        const chipId = safeStr(chipIdArg, 80);
        setAiReview((r) => {
            if (!r) return r;
            if (chipId === "category") return { ...r, category_key: "", subcategory_key: "" };
            if (chipId === "subcategory") return { ...r, subcategory_key: "" };
            if (chipId === "title") return { ...r, title: "" };
            if (chipId === "description") return { ...r, description: "" };
            if (chipId === "price") return { ...r, suggested_price_range: { min: null, max: null, mid: null, confidence: null, sample_size: 0 }, suggested_price_min: null, suggested_price_max: null };
            if (chipId.startsWith("cf-")) {
                return { ...r, field_suggestions: r.field_suggestions.filter((x) => x.key !== chipId.slice(3)) };
            }
            return r;
        });
    };
    const applyAiSuggestion = async (kind, payload) => {
        if (kind === "category") {
            const p = isObj(payload) ? payload : {};
            const ok = await chooseCategory(safeKey(p.category), safeKey(p.subcategory),
                { ...(form.custom_fields.is_story === true ? { is_story: true } : {}),
                  ...(form.custom_fields.is_auction === true ? { is_auction: true } : {}) });
            if (ok) setAiReview((r) => r ? { ...r, category_key: "", subcategory_key: "" } : r);
            return ok;
        }
        if (kind === "field") {
            const p = isObj(payload) ? payload : {};
            const key = safeKey(p.key);
            if (!key) return false;
            const targetCat = (aiReview && aiReview.category_key) || form.category;
            const targetSub = (aiReview && aiReview.subcategory_key) || form.subcategory;
            if (!validateAiFieldSuggestion({ categories: safeCategories,
                categoryKey: targetCat, subcategoryKey: targetSub, suggestion: { key, value: deepForm(p.value) } })) {
                rejectAiSuggestion(`cf-${key}`);
                return false;
            }
            setForm((f) => ({ ...f, custom_fields: { ...f.custom_fields, [key]: deepForm(p.value) } }));
            rejectAiSuggestion(`cf-${key}`);
            return true;
        }
        if (kind === "title") { setForm((f) => ({ ...f, title: safeStr(payload, 1000) })); rejectAiSuggestion("title"); return true; }
        if (kind === "description") { setForm((f) => ({ ...f, description: safeStr(payload, 20000) })); rejectAiSuggestion("description"); return true; }
        if (kind === "price") { const price = strictPrice(payload); if (!price) return false; setForm((f) => ({ ...f, price })); rejectAiSuggestion("price"); return true; }
        return false;
    };
    const aiReviewPanel = () => {
        if (!aiReview) return null;
        const chips = [];
        const conf = (c) => { const n = numOrNull(c); return n != null ? ` · ${Math.round(Math.min(n, 1) * 100)}%` : ""; };
        const diff = (current, next) => `${safeStr(current, 1000) || "—"} ← ${safeStr(next, 1000)}`;
        if (aiReview.category_key && aiReview.category_key !== form.category
            && safeCategories.some((c) => c.key === aiReview.category_key
                && !["auctions", "all"].includes(c.key))) {
            const c = safeCategories.find((x) => x.key === aiReview.category_key);
            const sub = c ? c.subcategories.find((x) => x.key === aiReview.subcategory_key) : null;
            chips.push({ id: "category", testid: "ai-apply-category",
                label: `${tr("التصنيف")}: ${diff(pickName(cat), `${pickName(c)}${sub ? " › " + pickName(sub) : ""}`)}${conf(aiReview.confidence)}`,
                apply: () => applyAiSuggestion("category",
                    { category: aiReview.category_key, subcategory: aiReview.subcategory_key }) });
        } else if (aiReview.subcategory_key && aiReview.subcategory_key !== form.subcategory) {
            const sub = cat ? cat.subcategories.find((x) => x.key === aiReview.subcategory_key) : null;
            if (sub) chips.push({ id: "subcategory", testid: "ai-apply-subcategory",
                label: `${tr("الفئة الفرعية")}: ${diff(pickName(cat.subcategories.find((x) => x.key === form.subcategory)), pickName(sub))}${conf(aiReview.confidence)}`,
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
        const range = aiReview.suggested_price_range;
        const pMin = range.min != null ? range.min : aiReview.suggested_price_min;
        const pMax = range.max != null ? range.max : aiReview.suggested_price_max;
        const mid = range.mid || (pMin && pMax ? Math.round((pMin + pMax) / 2) : 0);
        if (mid && String(mid) !== String(form.price)) {
            const rangeText = pMin && pMax
                ? `${pMin.toLocaleString()} – ${pMax.toLocaleString()}`
                : mid.toLocaleString();
            const sample = range.sample_size || aiReview.sample_size;
            chips.push({ id: "price", testid: "ai-apply-price",
                label: `${t("price")}: ${diff(form.price, rangeText)}${conf(range.confidence != null ? range.confidence : aiReview.price_confidence)}${sample ? ` · ${sample} ${tr("إعلان")}` : ""}`,
                apply: () => applyAiSuggestion("price", String(mid)) });
        }
        for (const fsug of aiReview.field_suggestions) {
            if (String(form.custom_fields[fsug.key] != null ? form.custom_fields[fsug.key] : "") === String(fsug.value)) continue;
            const targetCat = aiReview.category_key || form.category;
            const targetSub = aiReview.subcategory_key || form.subcategory;
            if (!validateAiFieldSuggestion({ categories: safeCategories,
                categoryKey: targetCat, subcategoryKey: targetSub, suggestion: fsug })) continue;
            chips.push({ id: `cf-${fsug.key}`, testid: `ai-apply-field-${fsug.key}`,
                label: `${aiFieldLabel(fsug.key)}: ${diff(aiValueLabel(fsug.key, form.custom_fields[fsug.key] != null ? form.custom_fields[fsug.key] : ""), aiValueLabel(fsug.key, fsug.value))}${conf(fsug.confidence)}`,
                apply: () => applyAiSuggestion("field", fsug) });
        }
        if (!chips.length) return null;
        const acceptAll = async () => {
            if (!claimAction("ai-accept-all")) return;
            try {
                const ordered = [...chips].sort((a, b) =>
                    (a.id === "category" ? -1 : b.id === "category" ? 1 : 0));
                for (const chip of ordered) await chip.apply();
            } finally { releaseAction("ai-accept-all"); }
        };
        return (
            <div data-testid="ai-review-panel" className="p-3 rounded-2xl bg-[var(--primary)]/10  border border-[var(--primary)]/40  space-y-2">
                <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-[var(--primary-text)]" />
                    <span className="font-arabic font-bold text-sm text-[var(--text)]">{tr("اقتراحات الذكاء الاصطناعي")}</span>
                    <button type="button" data-testid="ai-accept-all" onClick={acceptAll}
                        className="hover:opacity-90 min-h-11 ms-auto px-2.5 py-1 rounded-full bg-[var(--primary)] text-[var(--on-primary)] text-[12px] font-arabic font-bold">{tr("قبول الكل")}</button>
                    <button type="button" data-testid="ai-review-dismiss" onClick={() => setAiReview(null)}
                        className="text-[12px] font-arabic font-bold text-[var(--text-muted)] hover:underline">{tr("إغلاق")}</button>
                </div>
                <p className="text-[12px] font-arabic-body text-[var(--text-muted)]">{tr("اضغط أي اقتراح لتطبيقه — لن يُستبدل ما كتبته دون اختيارك")}</p>
                <div className="flex flex-wrap gap-1.5">
                    {chips.map((chip) => (
                        <span key={chip.id} className="inline-flex items-center gap-1 ps-2.5 pe-1 py-1 rounded-full text-[12px] font-arabic font-bold border border-[var(--primary)]/40 bg-[var(--surface)]/70  text-[var(--text)]">
                            <button type="button" data-testid={chip.testid} onClick={chip.apply} className="text-start hover:underline">
                                {chip.label}
                            </button>
                            <button type="button" data-testid={`${chip.testid}-reject`}
                                onClick={() => rejectAiSuggestion(chip.id)}
                                aria-label={tr("رفض الاقتراح")}
                                className="min-w-11 min-h-11 -my-2.5 -me-2 rounded-full text-[var(--danger)] hover:bg-[var(--danger)]/10 flex items-center justify-center">
                                <X className="w-3.5 h-3.5" />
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
    const taxonomyBox = (extraPropsArg = {}) => { const extraProps = isObj(extraPropsArg) ? extraPropsArg : {};
        if (!cat) return null;
        const titleKey = TAXONOMY_BOX_TITLES[form.category] || null;
        return (
            <TaxonomyFields
                category={cat}
                subcategory={form.subcategory}
                value={form.custom_fields}
                onChange={(patch) => {
                    const cleanPatch = isObj(patch) ? patch : {};
                    setForm((f) => ({ ...f, custom_fields: cleanCfForm({ ...f.custom_fields, ...cleanPatch }) }));
                    for (const k of Object.keys(cleanPatch)) {
                        if (cleanPatch[k] !== "" && cleanPatch[k] != null) {
                            clearFieldError(`cf_${k}`);
                        }
                    }
                }}
                onFieldFilled={(fieldKey, nextValue) => {
                    const cfNow = { ...form.custom_fields,
                        [fieldKey]: nextValue };
                    if (fieldKey === "brand") { cfNow.model = ""; cfNow.trim = ""; }
                    if (fieldKey === "model") cfNow.trim = "";
                    const fieldsNow = cat
                        ? visibleFields(cat, form.subcategory, cfNow) : [];
                    // Only required/identity choices auto-advance;
                    // optional picks in more-details never yank scroll.
                    const filledDef = fieldsNow.find(
                        (f) => f.key === fieldKey);
                    if (!filledDef || (!filledDef.required
                        && filledDef.group !== "identity")) return;
                    const nextKey = nextEmptyRequiredFieldKey(
                        fieldsNow, cfNow, fieldKey);
                    // Picker choice may advance focus WITHIN the
                    // current step only; crossing steps is the
                    // seller's explicit Continue tap.
                    const nextDef = nextKey
                        ? fieldsNow.find((f) => f.key === nextKey) : null;
                    if (nextKey && nextDef
                        && stepPartForField(nextDef)
                            === stepPartForField(filledDef)) {
                        scrollToTestId(`field-${nextKey}`, true);
                    }
                }}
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
                icon={<PremiumCategoryIcon categoryKey={form.category} subcategoryKey={form.subcategory} size={16} className="text-[var(--primary-text)]" />}
                title={titleKey || pickName(cat)}
                errors={Object.fromEntries(Object.entries(shownErrors)
                    .filter(([k]) => k.startsWith("cf_"))
                    .map(([k, v]) => [k.slice(3), v]))}
                forceMoreOpen={Object.keys(shownErrors).some((k) => k.startsWith("cf_"))}
                context={{
                    title: form.title, city: form.city,
                    sellerType: sellerTypeDefault(user),
                    startingBid: form.price,
                }}
                currency={(country && country.currency) || form.currency || ""}
                onMoreToggle={() => funnel("posting_more_details_opened")}
                {...extraProps}
            />
        );
    };

    // Suggested title from identity fields (brand/model/year, type...).
    // Auto-fills only while the title is empty or still equals the
    // previous suggestion — a typed title is never overwritten.
    const subNode = cat ? cat.subcategories.find((x) => x.key === form.subcategory) || null : null;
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
    }, [titleSuggestion]);

    // Auction default duration actually set in state (item 4).
    useEffect(() => {
        if (!isAuction) return;
        if (!form.custom_fields.auction_duration && !form.custom_fields.end_date) {
            setForm((f) => (f.custom_fields.auction_duration || f.custom_fields.end_date
                ? f
                : { ...f, custom_fields: { ...f.custom_fields,
                    auction_duration: "7_days", end_time: undefined } }));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isAuction]);

    const priceMode = priceModeOf(form);
    const setPriceMode = (mode) => { if (!["fixed","negotiable","free","on_request"].includes(mode)) return; setForm((f) => ({
        ...f,
        giveaway: mode === "free" ? (f.giveaway || { kind: "giveaway", condition: "good", pickup_only: true, no_resale_pledge: false }) : f.giveaway,
        custom_fields: { ...f.custom_fields, price_mode: mode, negotiable: undefined },
    })); };

    // Auction extras kept from the old box: reserve / buy-now are system
    // keys (not taxonomy fields), plus the inline validation hints.
    const auctionExtras = () => {
        const cf = form.custom_fields;
        const startNum = strictPrice(form.price) ? Number(strictPrice(form.price)) : 0;
        const incrementRaw = cf.min_increment != null && cf.min_increment !== "" ? cf.min_increment : cf.bid_increment;
        const incrementNum = strictPrice(incrementRaw) ? Number(strictPrice(incrementRaw)) : 0;
        const buyNowNum = strictPrice(cf.buy_now_price) ? Number(strictPrice(cf.buy_now_price)) : 0;
        const incrementTooLow = incrementNum > 0 && startNum > 0 && incrementNum < startNum * 0.01;
        const buyNowBelowStart = buyNowNum > 0 && startNum > 0 && buyNowNum <= startNum;
        const numCell = (label, key, hint) => (
            <label className="block">
                <span className="block text-[12px] font-arabic font-bold text-[var(--text-muted)] mb-1">{label}</span>
                <div className="relative">
                    <input
                        type="number" inputMode="numeric" value={cf[key] != null ? String(cf[key]) : ""}
                        onChange={(e) => setForm((f) => ({ ...f, custom_fields: { ...f.custom_fields, [key]: safeStr(e && e.target ? e.target.value : "", 64) } }))}
                        data-testid={`field-${key}`}
                        className="w-full bg-[var(--surface-elevated)] rounded-xl px-2 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30 font-latin pe-10"
                    />
                    <span className="absolute end-2 top-1/2 -translate-y-1/2 text-[12px] font-bold text-[var(--primary-text)] pointer-events-none">{(country && country.currency) || form.currency || ""}</span>
                </div>
                {hint && <span className="block text-[12px] font-arabic-body text-[var(--text-muted)] mt-1">{hint}</span>}
            </label>
        );
        const suggestedIncrement = startNum > 0 ? Math.max(1, Math.round(startNum * 0.01)) : 0;
        return (
            <>
                <div className="col-span-2">
                    <span className="block text-[12px] font-arabic font-bold text-[var(--text-muted)] mb-1">{tr("مدة المزاد")}</span>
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
                            value={safeStr(cf.end_date, 32).slice(0, 16)}
                            onChange={(e) => setForm((f) => ({ ...f, custom_fields: { ...f.custom_fields, end_date: safeStr(e && e.target ? e.target.value : "", 32), end_time: undefined } }))}
                            className="mt-2 w-full bg-[var(--surface-elevated)] rounded-xl px-2 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30" />
                    )}
                </div>
                {numCell(tr("أقل زيادة"), "min_increment",
                    suggestedIncrement ? `${tr("المقترح:")} ${suggestedIncrement.toLocaleString()}` : null)}
                {numCell(tr("السعر الاحتياطي (سري)"), "reserve_price", tr("لن يُباع تحته"))}
                {numCell(tr("اشتر الآن (Buy Now)"), "buy_now_price", buyNowNum > 0 ? tr("سيُبرز في الكرت") : null)}
                {shownErrors.cf_end_date && (
                    <div className="col-span-2 text-[12px] text-[var(--danger)] font-arabic-body">{shownErrors.cf_end_date}</div>
                )}
                {shownErrors.cf_min_increment && (
                    <div className="col-span-2 text-[12px] text-[var(--danger)] font-arabic-body">{shownErrors.cf_min_increment}</div>
                )}
                {(incrementTooLow || buyNowBelowStart) && (
                    <div className="col-span-2 text-[12px] font-arabic-body text-[var(--warning)]  space-y-0.5" data-testid="auc-validation">
                        {incrementTooLow && <div><TriangleAlert className="w-4 h-4 inline-block align-[-2px]" /> {tr("أقل زيادة منخفضة جداً (يفضّل 1% من سعر البداية أو أعلى)")}</div>}
                        {buyNowBelowStart && <div><TriangleAlert className="w-4 h-4 inline-block align-[-2px]" /> {tr("سعر «اشتر الآن» يجب أن يكون أعلى من سعر البداية")}</div>}
                    </div>
                )}
            </>
        );
    };

    // Generated factual description from filled primary fields; seller
    // notes already typed are kept (regeneration replaces only the
    // previously generated block).
    const buildGeneratedDescription = () => {
        const cf = form.custom_fields;
        const lines = [];
        if (form.title) lines.push(form.title);
        const primary = cat ? visibleFields(cat, form.subcategory, cf)
            .filter((f) => f.prominence === "primary"
                && !["post_type", "negotiable", "salary_min", "salary_max",
                    "salary_period", "pricing_type", "rate"].includes(f.key)) : [];
        for (const f of primary) {
            const v = cf[f.key];
            if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)) continue;
            const details = Array.isArray(f.options_detail) ? f.options_detail : [];
            const detail = details.find((d) => isObj(d) && String(d.key) === String(v));
            lines.push(`${pickLabel(f)}: ${detail ? safeStr(detail.label || detail.label_ar, 300) : (Array.isArray(v) ? v.slice(0, 20).map((x) => safeStr(x, 300)).join(", ") : safeStr(v, 1000))}`);
        }
        if (form.city) lines.push(`${tr("المدينة")}: ${form.city}${form.district ? ` — ${form.district}` : ""}`);
        return generatedDescription(lines);
    };
    const generateDescription = () => {
        const generated = buildGeneratedDescription();
        if (!generated) return;
        descAutoSuppressedRef.current = false;
        setForm((f) => {
            const prev = safeStr(prevGeneratedDescRef.current, 20000);
            let next = generated;
            if (f.description && prev && f.description.includes(prev)) {
                next = f.description.replace(prev, generated);
            } else if (f.description && f.description.trim().length >= 5) {
                next = `${generated}\n${f.description}`;
            }
            prevGeneratedDescRef.current = generated;
            return { ...f, description: safeStr(next, 20000) };
        });
    };
    // Smart fill (server requires description >= 5 chars): while the
    // seller has not written their own notes, keep the description
    // generated from title + filled specs + city, updating as they
    // fill the basics. Their own text is never overwritten, and
    // manually clearing the field suppresses the refill.
    const autoDescKey = JSON.stringify({
        t: form.title, c: form.category, s: form.subcategory,
        city: form.city, d: form.district, cf: form.custom_fields,
    });
    useEffect(() => {
        if (descAutoSuppressedRef.current) return;
        if (!form.category || form.title.trim().length < 4) return;
        const generated = buildGeneratedDescription();
        if (!generated || generated.trim().length < 5) return;
        const prev = safeStr(prevGeneratedDescRef.current, 20000);
        if (form.description && form.description !== prev) return;
        if (form.description === generated) return;
        prevGeneratedDescRef.current = generated;
        setForm((f) => (f.description && f.description !== prev
            ? f : { ...f, description: generated }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [autoDescKey]);

    // Single media strip used in stage 1 and stage 2 (item 15):
    // add-more inside the strip, reorder, explicit cover, retry failed.
    const mediaStrip = (include3dArg = true) => { const include3d = include3dArg !== false; return (
        <div data-testid="media-strip" className="space-y-2">
            <div className="flex flex-wrap gap-2">
                <label className="cursor-pointer min-h-[44px] flex items-center gap-1.5 px-4 rounded-full border border-dashed border-[var(--border)] hover:border-[var(--primary)] text-xs font-arabic font-bold text-[var(--text)]">
                    <ImageIcon className="w-4 h-4 text-[var(--primary-text)]" /> {t("gallery")}
                    <input data-testid="upload-images" type="file" accept="image/*" multiple className="hidden" onChange={(e) => onFiles(e && e.target ? e.target.files : [], "image")} disabled={busy} />
                </label>
                <label className="cursor-pointer min-h-[44px] flex items-center gap-1.5 px-4 rounded-full border border-dashed border-[var(--border)] hover:border-[var(--primary)] text-xs font-arabic font-bold text-[var(--text)]">
                    <CameraIcon className="w-4 h-4 text-[var(--primary-text)]" /> {t("camera")}
                    <input data-testid="capture-camera" type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => onFiles(e && e.target ? e.target.files : [], "image")} disabled={busy} />
                </label>
                <label className="cursor-pointer min-h-[44px] flex items-center gap-1.5 px-4 rounded-full border border-dashed border-[var(--border)] hover:border-[var(--primary)] text-xs font-arabic font-bold text-[var(--text)]">
                    <Video className="w-4 h-4 text-[var(--primary-text)]" /> {tr("فيديو")}
                    <input data-testid="upload-videos" type="file" accept="video/*" className="hidden" onChange={(e) => onFiles(e && e.target ? e.target.files : [], "video")} disabled={busy} />
                </label>
                {include3d && (<label className="cursor-pointer min-h-[44px] flex items-center gap-1.5 px-4 rounded-full border border-dashed border-[var(--primary)]/40 hover:border-[var(--primary)]/60 text-xs font-arabic font-bold text-[var(--text)]">
                    <Box className="w-4 h-4 text-[var(--primary-text)]" /> {form.custom_fields.model_3d_url ? tr("استبدال نموذج 3D") : tr("نموذج 3D")}
                    <input data-testid="upload-model-3d" type="file" accept=".glb,.gltf,model/gltf-binary,model/gltf+json" className="hidden" onChange={(e) => onFiles(e && e.target ? e.target.files : [], "model")} disabled={busy} />
                </label>)}
                {form.custom_fields.model_3d_url && (
                    <button type="button" data-testid="remove-model-3d"
                        onClick={() => setForm((f) => ({ ...f, custom_fields: { ...f.custom_fields, model_3d_url: "" } }))}
                        className="min-h-[44px] px-4 rounded-full border border-[var(--danger)]/40 text-[var(--danger)] font-arabic font-bold text-xs hover:bg-[var(--danger)]/10">
                        {tr("إزالة نموذج 3D")}
                    </button>
                )}
            </div>
            {uploads.length > 0 && (
                <div data-testid="upload-progress-list" className="space-y-1.5">
                    {uploads.map((u) => (
                        <div key={u.id} className={`bg-[var(--surface-elevated)] rounded-xl px-3 py-2 border ${u.status === "error" ? "border-[var(--danger)]/40" : u.status === "done" ? "border-[var(--success)]/40" : "border-[var(--border)]"}`}>
                            <div className="flex items-center gap-2 mb-1">
                                {u.type === "image" ? <ImageIcon className="w-4 h-4 text-[var(--text-muted)]" /> : <Video className="w-4 h-4 text-[var(--text-muted)]" />}
                                <span className="font-arabic-body text-xs text-[var(--text)] truncate flex-1">{u.name}</span>
                                <span className="font-latin font-bold text-[12px] tabular-nums" data-testid={`progress-${u.id}`}>
                                    {u.status === "error" ? tr("فشل") : u.status === "done" ? <Check className="w-4 h-4 inline-block" /> : `${u.progress}%`}
                                </span>
                                {u.status === "error" && u.file && (
                                    <button type="button" data-testid={`upload-retry-${u.id}`} onClick={() => retryUpload(u)}
                                        className="text-[12px] font-arabic font-bold text-[var(--primary-text)] hover:underline">
                                        {tr("إعادة المحاولة")}
                                    </button>
                                )}
                            </div>
                            <div className="h-1.5 bg-[var(--border)]/40 rounded-full overflow-hidden">
                                <div className={`h-full rounded-full transition-all duration-200 ${u.status === "error" ? "bg-[var(--danger)]" : u.status === "done" ? "bg-[var(--success)]" : "bg-[var(--primary)]"}`}
                                    style={{ width: `${u.status === "error" ? 100 : u.progress}%` }} />
                            </div>
                            {u.error && <div className="text-[12px] text-[var(--danger)] mt-1 font-arabic-body">{u.error}</div>}
                        </div>
                    ))}
                </div>
            )}
            {form.images.length > 0 && (
                <ListingImageGrid images={form.images}
                    onReorder={reorderImages}
                    onRemove={(i) => setForm((f) => ({ ...f, images: f.images.filter((_, idx) => idx !== i) }))}
                    onCover={makeCover}
                    onMove={moveImage} />
            )}
            {form.videos.length > 0 && (
                <div className="grid grid-cols-2 gap-2">
                    {form.videos.map((src, i) => (
                        <div key={`${src}-${i}`} className="relative aspect-video rounded-xl overflow-hidden border border-[var(--border)] bg-[var(--brand-black)]">
                            <video src={src} controls aria-label={tr("فيديو")} className="w-full h-full object-cover"><track kind="captions" src={captionTrackSrc(form.video_captions?.[i])} srcLang="ar" label={tr("العربية")} default /></video>
                            <button type="button" data-testid={`remove-vid-${i}`} aria-label={tr("إزالة الفيديو")} onClick={() => setForm({ ...form, videos: form.videos.filter((_, idx) => idx !== i), video_captions: (form.video_captions || []).filter((_, idx) => idx !== i) })} className="absolute top-1 end-1 w-11 h-11 bg-[var(--danger)] text-[var(--on-danger)] rounded-full flex items-center justify-center"><X className="w-3.5 h-3.5" /></button>
                            <input type="url" dir="ltr" data-testid={`video-captions-${i}`} value={form.video_captions?.[i] || ""} placeholder={tr("رابط ترجمة WebVTT (.vtt) اختياري")} aria-label={tr("رابط ترجمة الفيديو")} onChange={(e) => { const next = [...(form.video_captions || [])]; next[i] = e.target.value.slice(0, 2048); setForm({ ...form, video_captions: next }); }} className="absolute bottom-1 inset-x-1 h-9 px-2 rounded-lg bg-[var(--surface)]/95 text-[var(--text)] text-[12px] border border-[var(--border)]" />
                        </div>
                    ))}
                </div>
            )}
        </div>
    ); };

    // One-page journey, two honest segments (basics -> publish)
    // derived from the real readiness state — no duplicated screen,
    // button or field; the stored draft step (1/2) is unchanged for
    // draft/API compatibility. Segment completion stays incremental
    // (combined simplified posting): basics completes once the
    // classification, title and price are in; publish completes
    // only when every required readiness item is done.
    const classificationComplete = Boolean(form.category)
        && (Boolean(form.subcategory) || !(cat && cat.subcategories.length)
            || form.custom_fields?.is_story === true)
        && (!["jobs", "services"].includes(form.category)
            || Boolean(form.custom_fields?.post_type));
    const readyDone = (key) => readiness.some((r) => r.key === key && r.done);
    const readySettled = (key) => readiness.every(
        (r) => r.key !== key || r.optional || r.done);
    const basicsDone = classificationComplete
        && readyDone("title") && readySettled("price");
    const publishDone = readiness.every((r) => r.optional || r.done);
    const stepLabels = {
        photos: tr("الصور"), category: tr("الفئة"),
        details: tr("التفاصيل"),
        price_location: tr("السعر والموقع"),
        description: tr("العنوان والوصف"),
        review: tr("التواصل والنشر"),
    };
    const stepDone = [
        form.images.length + form.videos.length > 0,
        classificationComplete,
        readySettled("fields") && Boolean(form.category),
        readySettled("price") && readyDone("city"),
        readyDone("title"),
        publishDone,
    ];
    const postSegments = POST_STEP_KEYS.map((key, i) => ({
        key, label: stepLabels[key], done: stepDone[i] && i < wizardStep,
    }));
    const currentSegment = POST_STEP_KEYS[wizardStep];
    const wizardNext = () => {
        if (wizardStep === 1 && !classificationComplete) {
            // Blocked advance must explain itself (mobile parity):
            // reopening an already-open grid was a silent dead tap.
            setCategoryOpen(true);
            const errs = collectErrors();
            const blocked = {};
            for (const k of ["category", "intent", "subcategory"]) {
                if (errs[k]) { blocked[k] = errs[k]; markTouched(k); }
            }
            if (Object.keys(blocked).length) {
                setFieldErrors((er) => ({ ...er, ...blocked }));
                setErr(tr("أكمل العناصر الناقصة قبل النشر"));
                focusFirstError(blocked);
            }
            return;
        }
        setWizardStep((v) => Math.min(5, v + 1));
        window.scrollTo({ top: 0, behavior: "smooth" });
    };
    const wizardBack = () => {
        setWizardStep((v) => Math.max(0, v - 1));
        window.scrollTo({ top: 0, behavior: "smooth" });
    };
    const firstMissing = readiness.find((r) => !r.optional && !r.done) || null;
    const goToSection = (key) => {
        const stepIndex = { media: 0, category: 1, intent: 1,
            basics: 2, fields: 2, price: 3, city: 3, location: 3,
            title: 4, description: 4, disclosure: 4,
            publish: 5 }[key];
        if (stepIndex != null) setWizardStep(stepIndex);
        if (["category", "intent", "basics"].includes(key)
            && (!form.category || key !== "basics")) setCategoryOpen(true);
        if (["city", "location"].includes(key)) setLocationOpen(true);
        const target = {
            category: "category-grid", intent: "intent-panel",
            title: "post-title", description: "post-description",
            price: "price-section", fields: "post-section-details",
            city: "location-summary", location: "post-section-location",
            disclosure: "readiness-card", media: "media-section",
            basics: form.category ? "post-section-details" : "category-grid",
            publish: "readiness-card",
        }[key] || "post-section-details";
        window.setTimeout(() => {
            try {
                const el = document.querySelector(`[data-testid="${target}"]`)
                    || document.querySelector('[data-testid="category-grid"]');
                if (el) el.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
            } catch (_) {}
        }, 60);
    };
    const draftStatusText = {
        saving: tr("جارٍ حفظ المسودة..."),
        saved: tr("حُفظت المسودة تلقائيًا"),
        error: tr("تعذر حفظ المسودة — ستُحاول مجددًا"),
        conflict: tr("تغيّرت المسودة من جهاز آخر"),
    }[draftState] || "";

    return (
        <div className="max-w-4xl mx-auto px-3 sm:px-6 py-6 pb-6">
            <div className="mb-6">
                <h1 className="font-arabic font-black text-2xl sm:text-3xl text-[var(--text)] mb-2">{t("post_title")}</h1>
                <ol data-testid="post-progress" className="flex items-stretch gap-1" aria-label={tr("خطوات إضافة الإعلان")}>
                    {postSegments.map((seg, i) => (
                        <li key={seg.key} className="flex-1 min-w-0">
                            <button type="button" data-testid={`post-step-${seg.key}`}
                                aria-current={currentSegment === seg.key ? "step" : undefined}
                                onClick={() => { if (i <= wizardStep || classificationComplete) setWizardStep(i); }}
                                className="w-full min-h-11 flex flex-col items-stretch justify-center gap-1 rounded-xl px-0.5">
                                <span className={`h-1.5 rounded-full ${seg.done ? "bg-[var(--primary)]" : currentSegment === seg.key ? "bg-[var(--primary-tint)]" : "bg-[var(--border)]"}`} />
                                <span className={`flex items-center justify-center gap-0.5 text-[12px] leading-tight font-arabic font-bold text-center ${currentSegment === seg.key ? "text-[var(--text)]" : "text-[var(--text-muted)]"}`}>
                                    {seg.done ? <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> : <span aria-hidden="true">{i + 1}</span>}
                                    <span className="break-words">{seg.label}</span>
                                </span>
                            </button>
                        </li>
                    ))}
                </ol>
                <div className="text-xs text-[var(--text-muted)] mt-2 font-arabic-body flex items-center justify-between gap-2">
                    <span>{tr("خطوة")} {wizardStep + 1} {tr("من")} {POST_STEP_KEYS.length} — {stepLabels[currentSegment]}</span>
                    {draftStatusText && <span data-testid="draft-status">{draftStatusText}</span>}
                </div>
            </div>

            {err && (
                <div data-testid="post-error-summary" role="alert"
                    className="bg-[var(--danger)]/10  text-[var(--danger)] text-sm rounded-xl p-3 mb-4 font-arabic-body">
                    <p className="font-bold">{err}</p>
                    {Object.keys(fieldErrors).length > 0 && (
                        <ul className="mt-1.5 space-y-0.5">
                            {Object.entries(fieldErrors).map(([key, msg]) => (
                                <li key={key}>
                                    <button type="button" data-testid={`post-error-jump-${key}`}
                                        className="min-h-11 text-start underline decoration-dotted underline-offset-4 hover:decoration-solid"
                                        onClick={() => focusFirstError({ [key]: msg })}>
                                        {msg}
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
            {draftConflict && (
                <div data-testid="draft-conflict" className="bg-[var(--warning)]/10  border border-[var(--warning)]/40 rounded-xl p-3 mb-4 font-arabic-body text-sm text-[var(--text)]">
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

            {/* Photos first (design §1, competitor standard): media
                + AI smart-fill, once, always visible so a photo/
                video can start the listing and smart-fill the
                category before any manual classification. */}
            <div data-testid="media-section" hidden={wizardStep !== 0} tabIndex={-1} className="bg-[var(--surface)] rounded-[20px] scroll-mt-24 p-5 border border-[var(--border)] space-y-4 shadow-sm">
                    {shownErrors.media && form.images.length + form.videos.length > 0 && !form.custom_fields?.is_story && (
                        <p className="text-[12px] text-[var(--danger)] font-arabic-body" data-testid="media-error">{shownErrors.media}</p>
                    )}
                    {form.images.length + form.videos.length > 0 && !form.custom_fields?.is_story ? (
                        <details data-testid="media-summary-details">
                            <summary className="font-arabic font-bold text-base text-[var(--text)] cursor-pointer">
                                {t("upload_media")} — {form.images.length}/30 {tr("صورة")} · {form.videos.length}/5 {tr("فيديو")} · {tr("إضافة المزيد")}
                            </summary>
                            <div className="mt-3 space-y-4">

                                {mediaStrip()}
                            </div>
                        </details>
                    ) : (<>
                    <div className="flex items-center justify-between gap-2">
                        <h2 className="font-arabic font-bold text-lg text-[var(--text)]">{t("upload_media")} <span className="text-xs font-normal text-[var(--text-muted)]">({tr("اختياري")})</span></h2>
                        {!form.category && (
                            <button type="button" data-testid="media-skip" className="shrink-0 min-h-11 px-3 rounded-full border border-[var(--primary)]/50 bg-[var(--primary-tint-bg)] hover:bg-[var(--primary-tint-bg)] hover:border-[var(--primary)] text-xs font-arabic font-bold text-[var(--text)] inline-flex items-center gap-1" onClick={() => setWizardStep(1)}>
                                {tr("تخطي إلى الفئة")} <ChevronLeft className="w-4 h-4 ltr:rotate-180" />
                            </button>
                        )}
                    </div>
                    {shownErrors.media && <p className="text-[12px] text-[var(--danger)] font-arabic-body">{shownErrors.media}</p>}
                    {mediaStrip()}
                    </>)}
                    <div className="flex flex-wrap gap-2" data-testid="start-media-row">
                        <label data-testid="sell-with-ai-btn" className={`cursor-pointer flex items-center gap-1.5 px-3 py-2 rounded-full border border-[var(--primary)] bg-[var(--primary)]/10 text-xs font-arabic font-bold text-[var(--text)] ${aiBusy ? "pointer-events-none opacity-70" : ""}`}>
                            <input type="file" accept="image/*" className="hidden" onChange={(e) => sellWithAI(e && e.target && e.target.files ? e.target.files[0] : null)} />
                            <Sparkle className="w-4 h-4 text-[var(--primary-text)]" /> {aiBusy ? tr("جارٍ تحليل الصورة...") : tr("تعبئة ذكية من صورة")}
                        </label>
                        <label data-testid="sell-with-ai-video-btn" className={`cursor-pointer flex items-center gap-1.5 px-3 py-2 rounded-full border border-[var(--accent)] bg-[var(--accent)]/10 text-xs font-arabic font-bold text-[var(--text)] ${aiBusy ? "pointer-events-none opacity-70" : ""}`}>
                            <input type="file" accept="video/*" className="hidden" onChange={(e) => sellWithAIVideo(e && e.target && e.target.files ? e.target.files[0] : null)} />
                            <Video className="w-4 h-4 text-[var(--primary-text)]" /> {aiBusy ? tr("جارٍ تحليل الفيديو...") : tr("تعبئة ذكية من فيديو")}
                        </label>
                    </div>
                    {aiReviewPanel()}
                    <details data-testid="ai-privacy-details">
                        <summary className="min-h-11 flex items-center text-[12px] font-arabic font-bold text-[var(--text-muted)] cursor-pointer">{tr("خصوصية التعبئة الذكية")}</summary>
                    <p className="text-[12px] text-[var(--text-muted)] font-arabic-body" data-testid="ai-privacy-disclosure">
                        {tr("عند استخدام التعبئة الذكية تُرسل نسخة مضغوطة منزوعة بيانات الموقع من الصورة إلى مزود ذكاء اصطناعي خارجي لتحليلها. تجنب الوجوه والوثائق ولوحات الأرقام. النشر اليدوي متاح دائمًا ومجاني.")}
                    </p>
                    </details>
            </div>

            {/* Design §2: category — collapses to a summary once
                complete and auto-advances to the details; "change"
                re-opens the picker in place instead of returning
                to another screen. */}
            <div data-testid="post-section-category" hidden={wizardStep !== 1} className="bg-[var(--surface)] rounded-[20px] p-5 border border-[var(--border)] scroll-mt-24 mt-4 shadow-sm">
                {classificationComplete && !categoryOpen ? (
                    <div data-testid="category-summary" className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                            <div className="text-[12px] font-arabic font-bold text-[var(--text-muted)]">{tr("التصنيف")}</div>
                            <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">
                                {pickName(cat) || tr("اختر الفئة")}
                                {subNode ? ` › ${pickName(subNode)}` : ""}
                            </div>
                            {form.custom_fields?.post_type && (
                                <div className="text-[12px] font-arabic-body text-[var(--text-muted)]">
                                    {form.custom_fields.post_type === "seeker" ? tr("باحث عن عمل")
                                        : form.custom_fields.post_type === "request" ? tr("طلب خدمة")
                                        : form.category === "jobs" ? tr("عرض وظيفة") : tr("تقديم خدمة")}
                                </div>
                            )}
                        </div>
                        <button type="button" data-testid="change-category" onClick={() => setCategoryOpen(true)}
                            className="shrink-0 min-h-11 px-4 rounded-full border border-[var(--primary)] bg-[var(--primary-tint-bg)] text-[var(--primary-text)] text-xs font-arabic font-bold">
                            {tr("تغيير")}
                        </button>
                    </div>
                ) : (<>
                    {drafts.length > 0 && !form.category && (
                        <details data-testid="draft-resume-details" className="mb-5">
                            <summary className="font-arabic font-bold text-sm text-[var(--text)] cursor-pointer">
                                {tr("مسوداتك المحفوظة")} ({drafts.length})
                            </summary>
                            <div className="mt-3">
                        <div data-testid="draft-resume-list" className="mb-5 space-y-2">
                            <div className="font-arabic font-bold text-sm text-[var(--text)] flex items-center gap-1.5">
                                <History className="w-4 h-4 text-[var(--primary-text)]" /> {tr("مسوداتك المحفوظة")}
                            </div>
                            {drafts.map((d) => (
                                <div key={d.id} className="flex items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-3">
                                    {(d.images || [])[0]
                                        ? <img src={d.images[0]} alt={d.title || ""} loading="lazy" decoding="async" width={44} height={44} className="w-11 h-11 rounded-xl object-cover shrink-0" />
                                        : <div className="w-11 h-11 rounded-xl bg-[var(--surface)] flex items-center justify-center shrink-0"><ImageIcon className="w-5 h-5 text-[var(--text-muted)]" /></div>}
                                    <button type="button" data-testid={`draft-resume-${d.id}`} onClick={() => applyDraft(d)} className="flex-1 min-w-0 text-start">
                                        <div className="font-arabic font-bold text-sm text-[var(--text)] truncate">{d.title || tr("مسودة بدون عنوان")}</div>
                                        <div className="text-[12px] text-[var(--text-muted)] font-arabic-body">
                                            {pickName(safeCategories.find((c) => c.key === d.category)) || d.category || ""}
                                            {d.city ? ` • ${d.city}` : ""}
                                            {d.updated_at ? ` • ${new Date(d.updated_at).toLocaleDateString()}` : ""}
                                        </div>
                                    </button>
                                    <span className="text-[12px] font-arabic font-bold text-[var(--primary-text)]">{tr("استئناف")}</span>
                                    <button type="button" data-testid={`draft-discard-${d.id}`} onClick={async () => { if (await confirmDialog(tr("هل تريد حذف المسودة الحالية نهائيًا؟"))) discardDraft(d); }} className="p-1.5 text-[var(--danger)]" aria-label={tr("حذف المسودة")}>
                                        <Trash2 className="w-4 h-4" />
                                    </button>
                                </div>
                            ))}
                        </div>
                            </div>
                        </details>
                    )}

                    {/* Category search by word / dialect synonym */}
                    <div className="relative mb-3">
                        <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-muted)]" />
                        <input aria-label={tr("ما الذي تريد نشره؟ اكتب كلمة واحدة…")}
                            data-testid="category-search"
                            value={catQuery}
                            onChange={(e) => setCatQuery(safeStr(e && e.target ? e.target.value : "", 200))}
                            placeholder={tr("ما الذي تريد نشره؟ اكتب كلمة واحدة…")}
                            className="w-full bg-[var(--surface-elevated)] rounded-2xl ps-10 pe-3 py-3 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30 font-arabic-body"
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
                                    <PremiumCategoryIcon categoryKey={c.key} subcategoryKey={sub?.key} size={15} className="text-[var(--primary-text)] shrink-0" />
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
                            className="mb-5 flex items-center gap-2 text-xs font-arabic font-bold text-[var(--primary-text)] hover:underline"
                        >
                            <History className="w-4 h-4" />
                            {tr("آخر فئة استخدمتها:")} {pickName(safeCategories.find((c) => c.key === lastCategory.category))}
                        </button>
                    )}
                    {!form.category && catSuggestion && (
                        <button type="button" data-testid="category-suggestion"
                            onClick={() => { chooseCategory(catSuggestion.category, catSuggestion.subcategory || "",
                                { ...(form.custom_fields?.is_story ? { is_story: true } : {}),
                                  ...(form.custom_fields?.is_auction ? { is_auction: true } : {}) },
                                { stayStage1: ["jobs", "services"].includes(catSuggestion.category) });
                                setCatSuggestion(null); }}
                            className="px-2.5 py-1.5 rounded-full text-[12px] font-arabic font-bold border border-[var(--primary)]/40 bg-[var(--primary)]/10  text-[var(--text)] flex items-center gap-1">
                            <Sparkles className="w-3.5 h-3.5 text-[var(--primary-text)]" />
                            {tr("التصنيف")}: {pickName(safeCategories.find((c) => c.key === catSuggestion.category))}
                            {catSuggestion.confidence != null ? ` · ${Math.round(catSuggestion.confidence * 100)}%` : ""}
                        </button>
                    )}

                    <h2 className="font-arabic font-black text-lg text-[var(--text)] mb-3 flex items-center gap-2"><Sparkles className="w-4 h-4 text-[var(--primary-text)]" /> {tr("ماذا تريد أن تنشر؟")}</h2>
                    <div data-testid="category-grid" className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-5">
                            {safeCategories.filter((c) => !["all", "auctions"].includes(c.key)).map((c) => (
                                <button
                                    key={c.key}
                                    type="button"
                                    data-testid={`cat-grid-${c.key}`}
                                    onClick={() => chooseCategory(c.key, "", {}, { stayStage1: true })}
                                    aria-pressed={form.category === c.key}
                                    className={`relative rounded-2xl border px-3 py-3 min-h-[56px] text-start font-arabic font-bold text-sm text-[var(--text)] transition-all hover:border-[var(--primary)] hover:bg-[var(--primary-tint-bg)] flex items-center gap-2.5 ${form.category === c.key ? "border-[var(--primary)] bg-[var(--primary-tint-bg)] ring-2 ring-[var(--primary)]/30" : "border-[var(--border)] bg-[var(--surface-elevated)]"}`}
                                >
                                    <span className="w-10 h-10 rounded-xl bg-[var(--primary-tint-bg)] border border-[var(--primary)]/20 flex items-center justify-center shrink-0">
                                        <PremiumCategoryIcon categoryKey={c.key} size={20} className="text-[var(--primary-text)]" />
                                    </span>
                                    <span className="min-w-0">{pickName(c)}</span>
                                    {form.category === c.key && (
                                        <span className="absolute top-1.5 end-1.5 w-5 h-5 rounded-full bg-[var(--primary)] text-[var(--on-primary)] flex items-center justify-center">
                                            <Check className="w-3.5 h-3.5" />
                                        </span>
                                    )}
                                </button>
                            ))}
                        </div>
                    {/* Format modifiers (story/auction) are optional:
                        behind additional options, open when selected. */}
                    <details data-testid="format-options"
                        open={Boolean(form.custom_fields?.is_story || form.custom_fields?.is_auction)}>
                        <summary className="text-xs font-arabic font-bold text-[var(--primary-text)] cursor-pointer">
                            {tr("خيارات إضافية")} — {tr("نشر ستوري")} / {tr("إنشاء مزاد")}
                        </summary>
                    <div className="flex flex-wrap gap-2 mt-2" data-testid="format-chips">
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
                        <p className="text-[12px] text-[var(--text-muted)] font-arabic-body mt-2">
                            {form.custom_fields?.is_story
                                ? tr("صيغة ستوري: اختر الفئة الحقيقية ثم ارفع فيديو قصيرًا")
                                : tr("صيغة مزاد: اختر الفئة الحقيقية ثم حدد سعر البداية والمدة")}
                        </p>
                    )}
                    </details>

                    {/* Intent (jobs/services) + subcategory, asked once */}
                    {form.category && (
                        <div className="mt-5 space-y-3" data-testid="stage1-selection">
                            <div className="font-arabic font-bold text-sm text-[var(--text)]">
                                {pickName(cat)}
                                {subNode ? ` › ${pickName(subNode)}` : ""}
                            </div>
                            {shownErrors.category && <p className="text-[12px] text-[var(--danger)] font-arabic-body">{shownErrors.category}</p>}
                            {["jobs", "services"].includes(form.category) && (
                                <div data-testid="intent-panel" tabIndex={-1}
                                    className={`rounded-2xl border-2 p-3 ${shownErrors.intent ? "border-[var(--danger)]/40" : "border-[var(--border)]"}`}>
                                    <div className="text-sm font-arabic font-bold text-[var(--text)] mb-2">{tr("نية النشر")} <span className="text-[var(--primary-text)]">*</span></div>
                                    <div className="grid grid-cols-2 gap-2">
                                        {(form.category === "jobs"
                                            ? [["offer", tr("عرض وظيفة")], ["seeker", tr("باحث عن عمل")]]
                                            : [["offer", tr("تقديم خدمة")], ["request", tr("طلب خدمة")]]
                                        ).map(([key, label]) => (
                                            <button key={key} type="button" data-testid={`intent-${key}`}
                                                onClick={() => { setForm((f) => ({
                                                    ...f,
                                                    subcategory: f.subcategory,
                                                    custom_fields: { ...f.custom_fields, post_type: key },
                                                })); clearFieldError("intent");
                                                    if (form.subcategory) {
                                                        setCategoryOpen(false);
                                                        setWizardStep(2);
                                                    } else {
                                                        advanceToTestId("subcategory-panel");
                                                    } }}
                                                aria-pressed={form.custom_fields?.post_type === key} className={`rounded-2xl py-3 px-3 min-h-[52px] font-arabic font-bold text-sm border-2 transition-all ${form.custom_fields?.post_type === key ? "bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)] shadow-sm" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)] hover:border-[var(--primary)]/60"}`}>
                                                {label}
                                            </button>
                                        ))}
                                    </div>
                                    {shownErrors.intent && <p className="text-[12px] text-[var(--danger)] font-arabic-body mt-1">{shownErrors.intent}</p>}
                                </div>
                            )}
                            {cat?.subcategories?.length > 0 && (
                                <div data-testid="subcategory-panel" tabIndex={-1}
                                    className={`rounded-2xl border-2 p-3 ${shownErrors.subcategory ? "border-[var(--danger)]/40" : "border-[var(--border)]"}`}>
                                    <div className="text-sm font-arabic font-bold text-[var(--text)] mb-2">{tr("الفئة الفرعية")} <span className="text-[var(--primary-text)]">*</span></div>
                                    {cat.subcategories.length > 8 && (
                                        <input data-testid="subcategory-search" value={subQuery}
                                            onChange={(e) => setSubQuery(safeStr(e && e.target ? e.target.value : "", 200))}
                                            placeholder={tr("ابحث في التصنيفات الفرعية...")}
                                            aria-label={tr("ابحث في التصنيفات الفرعية...")}
                                            className="w-full mb-2 bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30 font-arabic-body" />
                                    )}
                                    <div className="flex flex-wrap gap-1.5">
                                        {cat.subcategories.filter((sub) => !subQuery.trim()
                                            || pickName(sub).includes(subQuery.trim())
                                            || sub.key.includes(subQuery.trim().toLowerCase())).map((sub) => (
                                            <button key={sub.key} type="button" data-testid={`sub-chip-${sub.key}`}
                                                onClick={() => {
                                                    const mirror = { services: "service_type", livestock: "animal_type", realestate: "property_type" }[form.category];
                                                    // Changing subcategory prunes fields that
                                                    // belong to the old one (boat_type must
                                                    // not ride into a car listing).
                                                    const kept = preserveCompatibleFields({
                                                        categories: safeCategories,
                                                        categoryKey: form.category,
                                                        subcategoryKey: sub.key,
                                                        customFields: form.custom_fields || {},
                                                    }).fields;
                                                    setForm((f) => ({
                                                        ...f, subcategory: sub.key,
                                                        custom_fields: mirror
                                                            ? { ...kept, [mirror]: sub.key }
                                                            : kept,
                                                    }));
                                                    clearFieldError("subcategory");
                                                    if (!["jobs", "services"].includes(form.category)
                                                        || form.custom_fields?.post_type) {
                                                        setCategoryOpen(false);
                                                        setWizardStep(2);
                                                    } else {
                                                        advanceToTestId("intent-panel");
                                                    }
                                                }}
                                                aria-pressed={form.subcategory === sub.key}
                                                className={`px-3 py-2 min-h-11 rounded-full text-xs font-arabic font-bold border transition-all inline-flex items-center gap-1.5 ${form.subcategory === sub.key ? "bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)] shadow-sm" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)] hover:border-[var(--primary)]/60"}`}
                                            >
                                                {form.subcategory === sub.key
                                                    ? <Check className="w-4 h-4 shrink-0" />
                                                    : <PremiumCategoryIcon categoryKey={form.category} subcategoryKey={sub.key} size={14} className="shrink-0 text-[var(--primary-text)]" />}
                                                {pickName(sub)}
                                            </button>
                                        ))}
                                    </div>
                                    {shownErrors.subcategory && <p className="text-[12px] text-[var(--danger)] font-arabic-body mt-1">{shownErrors.subcategory}</p>}
                                </div>
                            )}
                        </div>
                    )}
                </>)}
            </div>

            {/* Design §3-5: identity specs (required + naming only,
                optional folded), one suggested title, then price. */}
            {form.category && (
                <div data-testid="post-section-details" hidden={![2, 3, 4].includes(wizardStep)} tabIndex={-1} className="bg-[var(--surface)] rounded-[20px] p-5 border border-[var(--border)] space-y-4 scroll-mt-24 mt-4 shadow-sm outline-none">
                    {/* Mode banners */}
                    {form.custom_fields?.is_story && (
                        <div className="flex items-center gap-3 p-3 rounded-2xl bg-[var(--danger)]/10  border border-[var(--danger)]/40 ">
                            <Film className="w-5 h-5 text-[var(--danger)] shrink-0" />
                            <div className="flex-1">
                                <div className="font-arabic font-bold text-sm text-[var(--text)]">{tr("وضع الستوري — فيديو قصير مطلوب")}</div>
                                <div className="font-arabic-body text-[12px] text-[var(--text-muted)]">{tr("ارفع فيديو + عنوان + سعر + مدينة. لا حاجة لتفاصيل كثيرة.")}</div>
                            </div>
                        </div>
                    )}
                    {form.custom_fields?.is_auction && (
                        <div className="flex items-center gap-3 p-3 rounded-2xl bg-[var(--warning)]/10  border border-[var(--warning)]/40 ">
                            <Gavel className="w-5 h-5 text-[var(--warning)] shrink-0" />
                            <div className="flex-1">
                                <div className="font-arabic font-bold text-sm text-[var(--text)]">{tr("وضع المزاد")}</div>
                                <div className="font-arabic-body text-[12px] text-[var(--text-muted)]">{tr("السعر الذي تضعه هنا = السعر الابتدائي للمزايدة.")}</div>
                            </div>
                        </div>
                    )}
                    {form.custom_fields?.is_deal && (
                        <div className="flex items-center gap-3 p-3 rounded-2xl bg-[var(--danger)]/10  border border-[var(--danger)]/40 ">
                            <Tag className="w-5 h-5 text-[var(--danger)] shrink-0" />
                            <div className="flex-1">
                                <div className="font-arabic font-bold text-sm text-[var(--text)]">{tr("وضع صفقة اليوم")}</div>
                                <div className="font-arabic-body text-[12px] text-[var(--text-muted)]">{tr("يظهر إعلانك في قسم صفقات اليوم بسعر منافس — مجاناً وبنفس قواعد الظهور العادل.")}</div>
                            </div>
                        </div>
                    )}

                    <div className="flex items-center justify-between gap-2">
                        <h2 className="font-arabic font-bold text-lg text-[var(--text)]">{t("listing_details")}</h2>
                        <button type="button" data-testid="discard-current-draft" onClick={discardCurrentDraft}
                            className="text-[12px] font-arabic font-bold text-[var(--danger)] hover:underline flex items-center gap-1">
                            <Trash2 className="w-4 h-4" /> {tr("حذف المسودة")}
                        </button>
                    </div>

                    {/* Primary taxonomy fields first (basics order, item 3).
                        Jobs/services salary/rate composites live inside. */}
                    {form.category && !form.custom_fields?.is_story && wizardStep === 2
                        && taxonomyBox({ stepPart: "details" })}
                    {form.category && !form.custom_fields?.is_story && wizardStep === 3
                        && taxonomyBox({ stepPart: "price",
                            children: isAuction ? auctionExtras() : null })}
                    {isAuction && !cat && wizardStep === 3 && (
                        <div className="grid grid-cols-2 gap-3" data-testid="auction-extras">{auctionExtras()}</div>
                    )}
                    {isAuction && wizardStep === 3 && (
                        <p className="text-[12px] font-arabic-body text-[var(--text-muted)]">{tr("مدة المزاد من يوم إلى 7 أيام كحد أقصى؛ وينتهي تلقائيًا ويُنقل إلى ملفك الشخصي.")}</p>
                    )}
                    {qualityWarnings.length > 0 && (
                        <p data-testid="quality-warnings" className="text-[12px] text-[var(--warning)]  font-arabic-body">
                            {tr("تنبيه جودة — حقول ناقصة من الإعلان الأصلي:")} {qualityWarnings.join("، ")}
                        </p>
                    )}

                    {/* Title lives in description step; suggestion live */}
                    <div hidden={wizardStep !== 4}>
                        <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1.5">{form.category === "jobs" ? tr("المسمى الوظيفي") : t("title")} <span className="text-[var(--primary-text)]">*</span></label>
                        <input aria-label={form.category === "jobs" ? tr("مثال: مندوب مبيعات") : tr("مثال: تويوتا كامري 2020 — وارد الخليج")} data-testid="post-title" value={form.title} onChange={(e) => { const v = safeStr(e && e.target ? e.target.value : "", 1000); setForm((f) => ({ ...f, title: v, custom_fields: f.category === "jobs" ? { ...f.custom_fields, job_title: v } : f.custom_fields })); setFieldErrors((er) => ({ ...er, title: (touchedFields.title || submitAttempted) && v.trim().length < 4 ? tr("أدخل عنوانًا من 4 أحرف على الأقل") : undefined })); }} onBlur={() => { markTouched("title"); setFieldErrors((e) => ({ ...e, title: form.title.trim().length >= 4 ? undefined : tr("أدخل عنوانًا من 4 أحرف على الأقل") })); }} maxLength={120} className={`w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border ${shownErrors.title ? "border-[var(--danger)]/40" : "border-[var(--border)]"} text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30 font-arabic-body`} placeholder={form.category === "jobs" ? tr("مثال: مندوب مبيعات") : tr("مثال: تويوتا كامري 2020 — وارد الخليج")} />
                        {shownErrors.title && <p role="alert" className="text-[12px] text-[var(--danger)] font-arabic-body mt-1">{shownErrors.title}</p>}
                        {form.category !== "jobs" && titleSuggestion && form.title !== titleSuggestion && (
                            <button type="button" data-testid="title-suggestion" onClick={() => setForm({ ...form, title: titleSuggestion })} className="text-[12px] text-[var(--primary-text)] font-arabic-body mt-1 flex items-center gap-1 hover:underline">
                                <Sparkles className="w-3.5 h-3.5" /> {tr("العنوان المقترح:")} {titleSuggestion}
                            </button>
                        )}
                    </div>

                    {/* Price: adaptive — jobs/services use the salary/rate
                        composite in the taxonomy box above (item 5/7). */}
                    {["jobs", "services"].includes(form.category) && wizardStep === 3 && (
                        <p className="text-[12px] text-[var(--text-muted)] font-arabic-body" data-testid="adaptive-price-note">
                            {form.category === "jobs"
                                ? tr("الراتب يُدخل في مكوّن الراتب ضمن تفاصيل الوظيفة أعلاه")
                                : tr("الأجر يُدخل في مكوّن التسعير ضمن تفاصيل الخدمة أعلاه")}
                        </p>
                    )}
                    {![ "jobs", "services"].includes(form.category) && form.category && wizardStep === 3 && (
                        <div data-testid="price-section" className="scroll-mt-24">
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
                                            aria-pressed={priceMode === mode}
                                            className={`px-3.5 py-2 min-h-11 rounded-full text-xs font-arabic font-bold border transition-all inline-flex items-center gap-1 ${priceMode === mode ? "bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)] shadow-sm" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)] hover:border-[var(--primary)]/60"}`}
                                        >
                                            {{ fixed: tr("سعر ثابت"), negotiable: tr("قابل للتفاوض"),
                                               on_request: tr("عند التواصل"), free: tr("مجاني") }[mode]}
                                            {priceMode === mode && <Check className="w-4 h-4" />}
                                        </button>
                                    ))}
                                </div>
                            )}
                            {!isAuction && priceMode === "free" && (
                                <div data-testid="giveaway-box" className="rounded-2xl border border-[var(--success)]/40 bg-[var(--success)]/10 p-3 mb-2">
                                    <p className="text-xs font-arabic font-bold text-[var(--text)]">
                                        {tr("عطاء بسعر صفر مقصود — سيظهر في القسم المجاني")}
                                    </p>
                                    <div className="flex flex-wrap gap-2 mt-2">
                                        <select aria-label={tr("نوع العطاء")} data-testid="giveaway-kind"
                                            value={(form.giveaway || {}).kind || "giveaway"}
                                            onChange={(e) => setForm((f) => ({ ...f, giveaway: { kind: "giveaway", condition: "good", pickup_only: true, no_resale_pledge: false, ...(f.giveaway || {}), kind: e.target.value } }))}
                                            className="min-h-12 px-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] font-arabic-body text-sm">
                                            <option value="giveaway">{tr("عطاء مجاني")}</option>
                                            <option value="reuse">{tr("إعادة استخدام")}</option>
                                            <option value="donation">{tr("تبرع")}</option>
                                        </select>
                                        <select aria-label={tr("حالة السلعة")} data-testid="giveaway-condition"
                                            value={(form.giveaway || {}).condition || "good"}
                                            onChange={(e) => setForm((f) => ({ ...f, giveaway: { kind: "giveaway", condition: "good", pickup_only: true, no_resale_pledge: false, ...(f.giveaway || {}), condition: e.target.value } }))}
                                            className="min-h-12 px-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] font-arabic-body text-sm">
                                            <option value="new">{tr("جديد")}</option>
                                            <option value="like_new">{tr("كالجديد")}</option>
                                            <option value="good">{tr("حالة جيدة")}</option>
                                            <option value="used">{tr("مستعمل")}</option>
                                            <option value="needs_repair">{tr("يحتاج إصلاحًا")}</option>
                                        </select>
                                    </div>
                                    <label className="flex gap-2 mt-2 text-xs font-arabic-body text-[var(--text)] min-h-12 items-center">
                                        <input type="checkbox" data-testid="giveaway-pledge" className="w-5 h-5 shrink-0"
                                            checked={Boolean((form.giveaway || {}).no_resale_pledge)}
                                            onChange={(e) => setForm((f) => ({ ...f, giveaway: { kind: "giveaway", condition: "good", pickup_only: true, ...(f.giveaway || {}), no_resale_pledge: e.target.checked } }))} />
                                        {tr("أتعهد أن هذا عطاء مجاني كليًا بلا أي مقابل، وأن المستلم لن يعيد بيعه")}
                                    </label>
                                </div>
                            )}
                            {(isAuction || ["fixed", "negotiable"].includes(priceMode)) && (
                                <div className="relative">
                                    <input aria-label={tr("أدخل السعر")} data-testid="post-price" type="number" inputMode="numeric" value={form.price}
                                        onChange={(e) => { const v = safeStr(e && e.target ? e.target.value : "", 64); setForm((f) => ({ ...f, price: v,
                                            custom_fields: { ...f.custom_fields, starting_bid: undefined, starting_price: undefined } }));
                                            setFieldErrors((er) => ({ ...er, price: (touchedFields.price || submitAttempted) && v && !(strictPrice(v) && Number(strictPrice(v)) > 0) ? tr("أدخل سعرًا صحيحًا أكبر من صفر") : undefined })); }} onBlur={() => { markTouched("price"); if (form.price && !(strictPrice(form.price) && Number(strictPrice(form.price)) > 0)) setFieldErrors((er) => ({ ...er, price: tr("أدخل سعرًا صحيحًا أكبر من صفر") })); }}
                                        className={`w-full bg-[var(--surface-elevated)] rounded-xl px-4 py-3 text-base border ${shownErrors.price ? "border-[var(--danger)]/40" : "border-[var(--border)]"} text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30 font-latin font-bold tracking-wider`}
                                        placeholder={tr("أدخل السعر")} style={{ minHeight: "48px" }} />
                                </div>
                            )}
                            {shownErrors.price && <p className="text-[12px] text-[var(--danger)] font-arabic-body mt-1">{shownErrors.price}</p>}
                            {priceHintBusy && <p className="text-[12px] text-[var(--text-muted)] font-arabic-body mt-1">{tr("جارٍ الحساب...")}</p>}
                            {priceHint && !isAuction && (
                                <div data-testid="price-hint" className="mt-2 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] p-3 text-xs font-arabic-body text-[var(--text-muted)]">
                                    {priceHint.p25 != null ? (
                                        <>
                                            <span>
                                                {tr("إعلانات مشابهة في دولتك:")} {priceHint.p25.toLocaleString()} – {(priceHint.p75 || priceHint.p25).toLocaleString()} {(country && country.currency) || ""}
                                                {" "}({tr("الوسيط")} {(priceHint.median || 0).toLocaleString()}{"\u060c"} {priceHint.sample_size} {tr("إعلان")}
                                                {priceHint.confidence ? `، ${tr("الثقة")}: ${priceHint.confidence}` : ""})
                                            </span>
                                            <button type="button" data-testid="price-hint-apply" onClick={() => { if (priceHint.median) setForm((f) => ({ ...f, price: String(Math.round(priceHint.median)) })); }} className="ms-2 font-arabic font-bold text-[var(--primary-text)] hover:underline">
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

            {/* Design §6 / one page section 4: location asked once
                (account/IP city summary with change, never
                re-asked) + contact, disclosure and readiness. */}
            {form.category && (
                <div data-testid="post-section-location" hidden={wizardStep !== 3} className="bg-[var(--surface)] rounded-[20px] p-5 border border-[var(--border)] space-y-4 mt-4 scroll-mt-24 shadow-sm">
                    <button type="button" data-testid="location-summary" aria-expanded={locationOpen} onClick={() => setLocationOpen((v) => v !== true)} className="w-full min-h-11 flex items-center justify-between gap-2 text-start">
                        <span className="font-arabic font-bold text-base text-[var(--text)] flex items-center gap-2">
                            <MapPin className="w-4 h-4 text-[var(--primary-text)]" /> {tr("الموقع")}
                            <span className="text-sm font-arabic-body font-normal text-[var(--text-muted)]">
                                {form.city ? `${form.city}${form.district ? ` — ${form.district}` : ""}` : tr("اختر المدينة")}
                            </span>
                        </span>
                        <span className="shrink-0 inline-flex items-center gap-1 text-xs font-arabic font-bold text-[var(--primary-text)]">
                            {form.city && !locationOpen ? tr("تغيير") : ""}
                            <ChevronDown className={`w-4 h-4 transition-transform ${locationOpen ? "rotate-180" : ""}`} />
                        </span>
                    </button>
                    {shownErrors.city && !form.city && <p className="text-[12px] text-[var(--danger)] font-arabic-body">{shownErrors.city}</p>}
                    {locationOpen && (<>
                    <div className="flex items-center justify-between gap-2">
                        <h2 className="font-arabic font-bold text-lg text-[var(--text)] flex items-center gap-2"><MapPin className="w-4 h-4 text-[var(--primary-text)]" />{tr(" حدد الموقع")}</h2>
                    </div>
                                        <div>
                        <div className="flex items-center justify-between mb-1.5 gap-2 flex-wrap">
                            <label className="block text-sm font-arabic font-bold text-[var(--text)]">
                                {tr("المدينة")} <span className="text-[var(--primary-text)]">*</span>
                                {country && country.flag && <span className="ms-2 text-[12px] font-normal text-[var(--text-muted)]">({country.flag} {country.name_ar})</span>}
                            </label>
                            <button
                                type="button"
                                data-testid="post-geo-locate-btn"
                                onClick={geoLocateAndFill}
                                disabled={geoBusy === true}
                                className="text-[12px] font-arabic font-bold text-[var(--success)] hover:underline flex items-center gap-1 disabled:opacity-50"
                                title={tr("اقترح المدينة والحي من موقعك الحالي")}
                            >
                                {geoBusy
                                    ? <><span className="inline-block w-3.5 h-3.5 border-2 border-[var(--success)]/60 border-t-transparent rounded-full animate-spin"></span> {tr("جاري التحديد...")}</>
                                    : <><Locate className="w-3.5 h-3.5" /> {tr("استخدم موقعي")}</>}
                            </button>
                        </div>
                        {geoMsg && (
                            <div className="text-[12px] font-arabic-body mb-2 px-2 py-1.5 rounded-lg bg-[var(--success)]/10  text-[var(--success)]  border border-[var(--success)]/40 ">
                                {geoMsg}
                            </div>
                        )}
                        <LocationPicker cityFirst
                            country={(editId && editCountry) || activeCountryCode || "SA"}
                            value={form.location || {}}
                            onChange={(nextArg) => {
                                const next = cleanSelection(nextArg);
                                const coords = pinManualRef.current === true
                                    ? null : selectionCoords(next);
                                setForm((f) => ({
                                    ...f,
                                    location: next,
                                    ...selectionNames(next),
                                    ...(coords ? { lat: coords.lat, lng: coords.lng } : {}),
                                }));
                                if (selectionNames(next).city) clearFieldError("city");
                            }}
                        />
                    </div>

                    <details data-testid="location-pin-details">
                        <summary className="text-xs font-arabic font-bold text-[var(--primary-text)] cursor-pointer">{tr("تحديد أدق على الخريطة (اختياري)")}</summary>
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-2">{tr("الدبوس اختياري: اضغط على الخريطة أو استخدم زر الموقع الحالي")}</p>
                    <div className="h-64 sm:h-80 rounded-2xl overflow-hidden border border-[var(--border)] mt-2">
                        <Suspense fallback={<div className="w-full h-full" aria-busy="true" />}>
                            <MapCanvas
                                center={form.lat != null && form.lng != null ? [form.lat, form.lng]
                                    : (() => { const c = countryCenter(activeCountryCode); return c ? [c.lat, c.lng] : [24.7136, 46.6753]; })()}
                                zoom={form.lat != null ? 14 : (countryCenter(activeCountryCode)?.zoom || 6)}
                                items={form.lat != null && form.lng != null
                                    ? [{ id: "pin", title: tr("موقع الإعلان"), lat: form.lat, lng: form.lng, category: form.category }] : []}
                                onMapClick={(latlng) => { const lat = safeLat(latlng && latlng.lat), lng = safeLng(latlng && latlng.lng); if (lat == null || lng == null) return; pinManualRef.current = true; setForm((f) => ({ ...f, lat, lng })); }} />
                        </Suspense>
                    </div>
                    {form.lat != null && <div className="text-xs text-[var(--success)] font-arabic-body">{tr("تم تحديد الموقع")}</div>}
                    </details>
                    </>)}
                </div>
            )}

            {/* Design §7: generated description (editable, one place)
                + defect disclosure always visible, never folded. */}
            {form.category && (
                <div data-testid="post-section-description" hidden={wizardStep !== 4} className="bg-[var(--surface)] rounded-[20px] p-5 border border-[var(--border)] space-y-4 mt-4 scroll-mt-24 shadow-sm">
                    {/* Description is server-required but smart-filled
                        from title/specs/city, so the editor collapses
                        behind additional details; a validation error
                        (or the summary tap) opens it in place. */}
                    <div data-testid="description-details">
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                            <label className="block text-sm font-arabic font-bold text-[var(--text)]">{t("description")} <span className="text-xs font-normal text-[var(--text-muted)]">({tr("اختياري")})</span></label>
                            <button type="button" data-testid="generate-description" onClick={generateDescription}
                                className="text-[12px] font-arabic font-bold text-[var(--primary-text)] hover:underline flex items-center gap-1">
                                <Sparkles className="w-3.5 h-3.5" /> {tr("توليد الوصف من المواصفات")}
                            </button>
                        </div>
                        <textarea aria-label={tr("ملاحظات البائع (اختياري) — المواصفات تُولّد من الحقول أعلاه")} data-testid="post-description" maxLength={4000} value={form.description} onChange={(e) => { const v = safeStr(e && e.target ? e.target.value : "", 20000); if (v.trim().length < 5) descAutoSuppressedRef.current = true; setForm((f) => ({ ...f, description: v })); setFieldErrors((er) => ({ ...er, description: undefined })); }} onBlur={() => setFieldErrors((e) => ({ ...e, description: undefined }))} rows={4} className={`w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border ${shownErrors.description ? "border-[var(--danger)]/40" : "border-[var(--border)]"} text-[var(--text)] outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30 font-arabic-body`} placeholder={tr("ملاحظات البائع (اختياري) — المواصفات تُولّد من الحقول أعلاه")} />
                        {shownErrors.description && <p className="text-[12px] text-[var(--danger)] font-arabic-body mt-1">{shownErrors.description}</p>}
                    </div>

                    {(disclosureRequired(form.category, form.subcategory,
                        form.custom_fields.post_type || form.post_type)
                        || form.defects_declaration && form.defects_declaration.status) && (
                        <div className="mt-4">
                            <DisclosureField category={form.category}
                                declaration={form.defects_declaration}
                                error={shownErrors.disclosure}
                                onChange={(d) => { setForm((f) => ({
                                    ...f, defects_declaration: cleanDefects(d) }));
                                    clearFieldError("disclosure"); }} />
                        </div>
                    )}
                </div>
            )}

            {/* Design §8: account contact by default, alternative folded;
                extras + readiness close the page. */}
            {form.category && (
                <div data-testid="post-section-contact" hidden={wizardStep !== 5} className="bg-[var(--surface)] rounded-[20px] p-5 border border-[var(--border)] space-y-4 mt-4 scroll-mt-24 shadow-sm">
                    <button type="button" data-testid="contact-summary" aria-expanded={contactOpen} onClick={() => setContactOpen((v) => v !== true)} className="w-full min-h-11 flex items-center justify-between gap-2 text-start">
                        <span className="font-arabic font-bold text-base text-[var(--text)] flex items-center gap-2">
                            <Phone className="w-4 h-4 text-[var(--primary-text)]" /> {tr("التواصل")}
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
                        <input data-testid="show-phone-checkbox" type="checkbox" checked={form.show_phone} onChange={(e) => setForm((f) => ({ ...f, show_phone: Boolean(e && e.target && e.target.checked === true) }))} className="w-4 h-4 accent-[var(--primary)]" />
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
                        // Stored numbers arrive as "+966510510455",
                        // "+966 510510455" or local "0510510455".
                        // Splitting on the first space made the
                        // no-space form render an EMPTY input with
                        // a wrong dial select while the invisible
                        // number still published. Parse the dial
                        // prefix properly; Arabic-Indic digits a
                        // seller types are converted, not deleted.
                        const asciiDigits = (v) => safeStr(v, 32)
                            .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
                            .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
                            .replace(/\D/g, "");
                        const parseContactPhone = (raw) => {
                            const compact = safeStr(raw, 32)
                                .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
                                .replace(/[\s()-]/g, "");
                            const dials = Object.values(DIAL_BY_CC)
                                .sort((a, b) => b.length - a.length);
                            for (const d of dials) {
                                if (compact.startsWith(d)) {
                                    return { dial: d,
                                        rest: asciiDigits(compact.slice(d.length)) };
                                }
                                if (compact.startsWith(d.slice(1))
                                    && compact.length > d.length + 5) {
                                    return { dial: d,
                                        rest: asciiDigits(compact.slice(d.length - 1)) };
                                }
                            }
                            // National numbers in the 7 markets
                            // never start with 0: that is the trunk
                            // prefix, dropped so "+20 0100..." is
                            // never published as-is.
                            return { dial,
                                rest: asciiDigits(compact).replace(/^0+/, "") };
                        };
                        const parsedPhone = parseContactPhone(form.contact_phone);
                        const accountPhone = safePhone(user && user.phone_full) || (user && user.country_code && user.phone ? `${DIAL_BY_CC[user.country_code] || ""}${user.phone}` : "");
                        const canUseAccountPhone = Boolean(user && user.phone_verified === true && accountPhone);
                        // Source is explicit state; switching source never
                        // erases the custom number (closure item 12).
                        const useAccountPhone = () => { if (canUseAccountPhone) setForm((f) => ({ ...f, contact_phone_source: "account" })); };
                        const useOtherPhone = () => setForm((f) => ({ ...f, contact_phone_source: "custom",
                            // No dial-only prefill: "+966" alone failed
                            // draft-save phone validation. The dial
                            // select shows the code; typing adds digits.
                            contact_phone: (f.contact_phone || "").replace(/^\+\d+\s*$/, "") }));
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
                                        <Check className="w-4 h-4 inline-block align-[-2px]" /> {tr("استخدم رقم حسابي")}
                                        {accountPhone && <div className="text-[12px] font-normal opacity-80 mt-0.5" dir="ltr">{accountPhone}</div>}
                                        {!canUseAccountPhone && <div className="text-[12px] font-normal opacity-80 mt-0.5">{tr("يلزم توثيق رقم الحساب أولاً")}</div>}
                                    </button>
                                    <button
                                        type="button"
                                        data-testid="use-other-phone-btn"
                                        onClick={useOtherPhone}
                                        className={`rounded-xl py-2.5 px-3 text-xs font-arabic font-bold border-2 transition-all ${usingOther ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}
                                    >
                                        <Pencil className="w-4 h-4 inline-block align-[-2px]" /> {tr("استخدم رقم آخر")}
                                    </button>
                                </div>
                                {!canUseAccountPhone && !usingOther && <p className="text-xs font-arabic-body text-[var(--warning)]  mb-2">{tr("وثّق رقمك من الملف الشخصي أو اختر رقمًا مخصصًا لهذا الإعلان")}</p>}
                                {usingOther && (
                                    <div className="flex items-stretch gap-0">
                                        <select
                                            aria-label={tr("مفتاح الدولة")} data-testid="contact-phone-dial-select"
                                            value={parsedPhone.dial}
                                            onChange={(e) => {
                                                const newDial = Object.values(DIAL_BY_CC).includes(e && e.target ? e.target.value : "") ? e.target.value : dial;
                                                setForm((f) => ({ ...f, contact_phone: `${newDial} ${parsedPhone.rest}`.trim() }));
                                            }}
                                            className="bg-[var(--surface-elevated)] border border-[var(--border)] rounded-s-xl px-2 py-3 text-sm font-arabic-body cursor-pointer outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30"
                                            dir="ltr"
                                        >
                                            {Object.entries(DIAL_BY_CC).map(([cc, d]) => (
                                                <option key={cc} value={d}>{d} ({cc})</option>
                                            ))}
                                        </select>
                                        <input aria-label={ph}
                                            data-testid="contact-phone-input"
                                            type="tel"
                                            autoComplete="tel-national"
                                            inputMode="tel"
                                            dir="ltr"
                                            placeholder={ph}
                                            value={parsedPhone.rest}
                                            onChange={(e) => {
                                                setForm((f) => ({ ...f, contact_phone: `${parsedPhone.dial} ${asciiDigits(e && e.target ? e.target.value : "").slice(0, 15)}`.trim() }));
                                            }}
                                            className="flex-1 px-4 py-3 rounded-e-xl bg-[var(--surface-elevated)] border border-s-0 border-[var(--border)] font-arabic-body text-sm outline-none focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/30"
                                        />
                                    </div>
                                )}
                            </div>
                        );
                    })()}

                    </>)}
                    {/* Final sweep A: listing mode — standard /
                        barter / rental + short-video flag. Server
                        revalidates combinations; jobs/services/
                        auctions stay standard. */}
                                        {!["jobs", "services", "auctions"].includes(form.category) && (
                        <button type="button" data-testid="price-more-toggle"
                            aria-expanded={priceMoreOpen || form.listing_mode !== "standard" || Boolean(form.min_offer_amount) || Boolean(form.short_video && form.short_video.enabled)}
                            onClick={() => setPriceMoreOpen((v) => v !== true)}
                            className="mt-4 flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--primary-text)] hover:underline">
                            <ChevronDown className={`w-4 h-4 transition-transform ${(priceMoreOpen || form.listing_mode !== "standard" || Boolean(form.min_offer_amount) || Boolean(form.short_video && form.short_video.enabled)) ? "rotate-180" : ""}`} />
                            {tr("خيارات إضافية")} — {tr("مقايضة / إيجار / حد أدنى للعروض / فيديو قصير")}
                        </button>
                    )}
{!["jobs", "services", "auctions"].includes(form.category)
                        && (priceMoreOpen || form.listing_mode !== "standard" || Boolean(form.min_offer_amount) || Boolean(form.short_video && form.short_video.enabled)) && (
                        <div data-testid="price-more-panel" className="mt-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 font-arabic">
                            <label className="block text-sm font-bold text-[var(--text)] mb-2">
                                {tr("نوع الإعلان")}
                                <select aria-label={tr("نوع الإعلان")} data-testid="listing-mode" value={form.listing_mode || "standard"}
                                    onChange={(e) => { setForm((f) => ({
                                        ...f, listing_mode: e.target.value,
                                        barter: e.target.value === "barter"
                                            ? (f.barter || { want_category: "", want_text: "", cash_difference: "none" }) : f.barter,
                                        rental_terms: e.target.value === "rental"
                                            ? (f.rental_terms || { min_days: 1, max_days: 30, min_condition_photos: 3 }) : f.rental_terms,
                                    })); if (e.target.value === "barter") advanceToTestId("barter-want-category");
                                        if (e.target.value === "rental") advanceToTestId("rental-min-days"); }}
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
                                        <select aria-label={tr("أريد بدلًا — الفئة")} data-testid="barter-want-category" required value={form.barter?.want_category || ""}
                                            onChange={(e) => setForm((f) => ({ ...f, barter: { ...f.barter, want_category: e.target.value } }))}
                                            className="mt-1 w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)]">
                                            <option value="">{tr("اختر الفئة")}</option>
                                            {safeCategories.filter((c) => c.key !== "all").map((c) => (
                                                <option key={c.key} value={c.key}>{pickName(c) || c.key}</option>
                                            ))}
                                        </select>
                                    </label>
                                    <label className="block text-sm font-bold text-[var(--text)]">
                                        {tr("فرق نقدي")}
                                        <select aria-label={tr("فرق نقدي")} value={form.barter?.cash_difference || "none"}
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
                                            onChange={(e) => setForm((f) => ({ ...f, barter: { ...f.barter, want_text: safeStr(e && e.target ? e.target.value : "", 500) } }))}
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
                                        <input aria-label={tr("أقل مدة (أيام)")} data-testid="rental-min-days" type="number" inputMode="numeric" min="1" max="30" value={form.rental_terms?.min_days ?? 1}
                                            onChange={(e) => setForm((f) => ({ ...f, rental_terms: { ...f.rental_terms, min_days: safeInt(e && e.target ? e.target.value : 0, 30) } }))}
                                            className="mt-1 w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)]" />
                                    </label>
                                    <label className="block text-sm font-bold text-[var(--text)]">
                                        {tr("أقصى مدة (أيام)")}
                                        <input type="number" inputMode="numeric" min="1" max="90" value={form.rental_terms?.max_days ?? 30}
                                            onChange={(e) => setForm((f) => ({ ...f, rental_terms: { ...f.rental_terms, max_days: safeInt(e && e.target ? e.target.value : 0, 365) } }))}
                                            className="mt-1 w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)]" />
                                    </label>
                                    <label className="block text-sm font-bold text-[var(--text)]">
                                        {tr("تأمين معلن (اختياري)")}
                                        <input type="number" inputMode="numeric" min="0" value={form.rental_terms?.deposit_amount ?? ""}
                                            onChange={(e) => setForm((f) => ({ ...f, rental_terms: { ...f.rental_terms, deposit_amount: !e || !e.target || e.target.value === "" ? null : (strictPrice(e.target.value) ? Number(strictPrice(e.target.value)) : null) } }))}
                                            className="mt-1 w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)]" />
                                    </label>
                                    <label className="block text-sm font-bold text-[var(--text)]">
                                        {tr("صور حالة مطلوبة")}
                                        <input type="number" inputMode="numeric" min="1" max="10" value={form.rental_terms?.min_condition_photos ?? 3}
                                            onChange={(e) => setForm((f) => ({ ...f, rental_terms: { ...f.rental_terms, min_condition_photos: safeInt(e && e.target ? e.target.value : 0, 20) } }))}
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
                                        <input aria-label={tr("العروض الأقل تُرفض تلقائيًا")} type="number" inputMode="numeric" min="0"
                                            value={form.min_offer_amount ?? ""}
                                            onChange={(e) => setForm((f) => ({ ...f, min_offer_amount: safeStr(e && e.target ? e.target.value : "", 64) }))}
                                            placeholder={tr("العروض الأقل تُرفض تلقائيًا")}
                                            className="mt-1 w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 border border-[var(--border)] text-[var(--text)]" />
                                    </label>
                                    <label className="block text-sm font-bold text-[var(--text)]">
                                        {tr("ظهور الحد الأدنى")}
                                        <select aria-label={tr("ظهور الحد الأدنى")} value={form.min_offer_visibility || "public"}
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
                                    <input type="number" inputMode="numeric" min="1" max="60" value={form.short_video.duration_seconds ?? 30}
                                        onChange={(e) => setForm((f) => ({ ...f, short_video: { ...f.short_video, duration_seconds: Math.min(60, safeInt(e && e.target ? e.target.value : 0, 60)) } }))}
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
                    <div data-testid="readiness-card" className="bg-[var(--surface-elevated)] rounded-[20px] p-4 mt-4 scroll-mt-24">
                        <h3 className="font-arabic font-bold text-sm text-[var(--text)] mb-2">
                            {tr("جاهزية الإعلان")} — {readiness.filter((r) => r.done && !r.optional).length}/{readiness.filter((r) => !r.optional).length} {tr("عناصر مطلوبة")}
                        </h3>
                        <ul className="text-sm font-arabic-body space-y-1">
                            {readiness.map((r) => (
                                <li key={r.key} className={r.done ? "text-[var(--success)]" : "text-[var(--text-muted)]"}>
                                    {r.done ? <Check className="w-4 h-4 inline-block align-[-2px]" /> : <Circle className="w-4 h-4 inline-block align-[-2px]" />} {r.label}
                                    {r.detail ? ` (${r.detail})` : ""}
                                    {r.optional && !r.done ? ` — ${tr("اختياري")}` : ""}
                                </li>
                            ))}
                        </ul>
                        {Object.values(shownErrors).filter(Boolean).length > 0 && (
                            <ul data-testid="publish-errors" className="mt-2 text-xs text-[var(--danger)] font-arabic-body space-y-0.5">
                                {Object.values(shownErrors).filter(Boolean).map((msg, i) => <li key={i}>• {msg}</li>)}
                            </ul>
                        )}
                        <DuplicateWarningPanel countryCode={activeCountryCode} draft={{
                            title: form.title || "",
                            price: strictPrice(form.price) ? Number(strictPrice(form.price)) : null,
                            category: form.category || "",
                            subcategory: form.subcategory || undefined,
                            city: form.city || undefined,
                            ...(editId ? { listing_id: editId } : {}),
                        }} />
                        <button type="button" data-testid="readiness-more-toggle" aria-expanded={readinessMoreOpen}
                            onClick={() => setReadinessMoreOpen((v) => v !== true)}
                            className="mt-3 flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--primary-text)] hover:underline">
                            <ChevronDown className={`w-4 h-4 transition-transform ${readinessMoreOpen ? "rotate-180" : ""}`} />
                            {tr("تفاصيل الظهور والجودة والمخاطر")}
                        </button>
                        {readinessMoreOpen && (<>
                        <button type="button" data-testid="post-discovery-preview" disabled={discoveryBusy || busy} onClick={previewDiscovery} className="mt-3 flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--primary-text)] hover:underline disabled:opacity-50">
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
                            price: strictPrice(form.price) ? Number(strictPrice(form.price)) : null,
                            category: form.category || "",
                            subcategory: form.subcategory || undefined,
                            custom_fields: cleanCfForm(form.custom_fields, true),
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
                            price: strictPrice(form.price) ? Number(strictPrice(form.price)) : null,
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
                        <button type="button" data-testid="preview-toggle" onClick={() => setShowPreview((v) => v !== true)} className="mt-3 flex items-center gap-1.5 text-xs font-arabic font-bold text-[var(--primary-text)] hover:underline">
                            <Eye className="w-4 h-4" /> {showPreview ? tr("إخفاء المعاينة") : tr("معاينة الإعلان قبل النشر")}
                        </button>
                        {showPreview && (
                            <div data-testid="listing-preview" className="mt-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
                                {(form.images || [])[0] && <img src={form.images[0]} alt={form.title || ""} loading="lazy" decoding="async" width={640} height={176} className="w-full h-44 object-cover" />}
                                <div className="p-3 space-y-1">
                                    <div className="font-arabic font-black text-base text-[var(--text)]">{form.title || tr("بدون عنوان")}</div>
                                    <div className="text-sm font-arabic-body text-[var(--text-muted)]">
                                        {pickName(cat)}{form.city ? ` • ${form.city}` : ""}
                                    </div>
                                    <div className="font-arabic font-black text-[var(--primary-text)]">
                                        {form.category === "jobs"
                                            ? (form.custom_fields?.salary_min || form.custom_fields?.salary_max
                                                ? `${form.custom_fields.salary_min || ""} – ${form.custom_fields.salary_max || ""} ${country?.currency || ""}`
                                                : tr("الراتب عند التواصل"))
                                            : form.category === "services"
                                            ? (form.custom_fields?.rate
                                                ? `${(strictPrice(form.custom_fields.rate) ? Number(strictPrice(form.custom_fields.rate)) : 0).toLocaleString()} ${(country && country.currency) || ""}`
                                                : tr("الأجر عند التواصل"))
                                            : priceMode === "free" ? tr("مجاني")
                                            : priceMode === "on_request" ? tr("السعر عند التواصل")
                                            : strictPrice(form.price) ? `${Number(strictPrice(form.price)).toLocaleString()} ${(country && country.currency) || form.currency}${priceMode === "negotiable" ? ` (${tr("قابل للتفاوض")})` : ""}`
                                            : tr("السعر مطلوب")}
                                    </div>
                                    <p className="text-sm font-arabic-body text-[var(--text-muted)] line-clamp-3">{form.description}</p>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {wizardStep === 5 && <div className="mt-6"><SafetyNotice testId="posting-safety-notice" /></div>}
            {/* Sticky one-page bar: readiness + jump-to-first-missing
                + the single publish action. No back/continue screens. */}
            <div data-testid="post-sticky-bar" className={`flex justify-between items-center gap-2 mt-6 sticky ${keyboardOpen ? "bottom-2" : "bottom-[calc(12px+env(safe-area-inset-bottom,0px))]"} bg-[var(--surface)]/90 backdrop-blur border border-[var(--border)] rounded-2xl shadow-lg p-2 -mx-3 sm:mx-0 z-10`} style={{ paddingBottom: "calc(8px + var(--safe-bottom))" }}>
                <span data-testid="readiness-count" className="text-xs font-arabic-body text-[var(--text-muted)]">
                    {readiness.filter((r) => r.done && !r.optional).length}/{readiness.filter((r) => !r.optional).length} {tr("عناصر مطلوبة")}
                    {firstMissing ? ` — ${firstMissing.label}` : ""}
                </span>
                {wizardStep > 0 && (
                    <button type="button" data-testid="post-back-btn" onClick={wizardBack}
                        className="hover:opacity-90 min-h-11 px-5 py-2.5 rounded-full bg-[var(--surface)] border border-[var(--border-strong)] text-[var(--text)] font-bold font-arabic flex items-center gap-1.5 text-sm">
                        {tr("رجوع")}
                    </button>
                )}
                {wizardStep < 5 && (
                    <button type="button" data-testid="post-next-btn" onClick={wizardNext}
                        className="hover:opacity-90 min-h-11 px-5 py-2.5 rounded-full bg-[var(--primary)] text-[var(--on-primary)] font-bold font-arabic flex items-center gap-1.5 text-sm">
                        {tr("متابعة")} <ChevronLeft className="w-4 h-4 ltr:rotate-180" />
                    </button>
                )}
                {wizardStep === 5 && (
                <button type="button" data-testid="submit-listing-btn" disabled={busy} aria-busy={busy || undefined} onClick={submit} className={`min-h-11 px-6 py-2.5 rounded-full bg-[var(--primary)] text-[var(--on-primary)] font-bold font-arabic disabled:opacity-40 flex items-center gap-1.5 text-sm shadow-md ring-2 ring-[var(--accent)]/60 hover:bg-[var(--primary-hover)] ${busy ? "shaary-btn-progress" : ""}`}>
                    <Check className="w-4 h-4" /> {busy ? t("loading") : (editId ? tr("حفظ التعديلات") : t("publish"))}
                </button>
                )}
            </div>
        </div>
    );
}

function EntryCard({ icon: Icon, label, sub, color, accent, border, onClick, testId }) {
    return (
        <button
            type="button"
            data-testid={testId}
            onClick={onClick}
            className={`relative overflow-hidden rounded-2xl border-2 ${border} bg-[var(--primary-tint-bg)] ${color} p-4 text-start aspect-[5/4] flex flex-col justify-between hover:scale-[1.02] hover:shadow-lg transition-all`}
        >
            <div className={`w-11 h-11 rounded-2xl bg-[var(--surface)]/70  flex items-center justify-center shadow-sm`}>
                <Icon className={`w-6 h-6 ${accent}`} />
            </div>
            <div>
                <h3 className={`font-arabic font-black text-base ${accent} mb-0.5`}>{label}</h3>
                <p className="text-[12px] text-[var(--text-muted)] font-arabic-body line-clamp-1">{sub}</p>
            </div>
        </button>
    );
}
