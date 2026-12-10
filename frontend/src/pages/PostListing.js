import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useNavigate, useSearchParams } from "react-router-dom";
import imageCompression from "browser-image-compression";
import api, { formatApiError } from "@/lib/api";
import TaxonomyFields, { firstMissingRequired } from "@/components/TaxonomyFields";
import * as Icons from "lucide-react";
import { Upload, X, Image as ImageIcon, Video, ChevronRight, Check, MapPin, ChevronLeft, Sparkles, Camera as CameraIcon, Sparkle, Locate, Megaphone, Gavel, Briefcase, Wrench, Film, Tag } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n, tr } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import { MapContainer, TileLayer, Marker, useMapEvents } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import LocationPicker from "@/components/LocationPicker";
import {
    selectionToIds, selectionNames, selectionCoords,
    fetchSelectionById, resolveLegacySelection,
} from "@/lib/locationSelection";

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
    const [discovery, setDiscovery] = useState(null);
    const [discoveryBusy, setDiscoveryBusy] = useState(false);
    const [form, setForm] = useState({
        category: "",
        subcategory: "",
        title: "",
        description: "",
        price: "",
        currency: "ر.س",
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
    });

    useEffect(() => {
        if (!loading && !user) nav("/login");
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

    // Load existing listing for editing
    useEffect(() => {
        if (!editId) return;
        api.get(`/listings/${editId}`).then(({ data }) => {
            setForm({
                category: data.category || "",
                subcategory: data.subcategory || "",
                title: data.title || "",
                description: data.description || "",
                price: data.price?.toString() || "",
                currency: data.currency || "ر.س",
                custom_fields: data.custom_fields || {},
                images: data.images || [],
                videos: data.videos || [],
                city: data.city || "",
                district: data.district || "",
                location: {},
                lat: data.lat || null,
                lng: data.lng || null,
                show_phone: data.show_phone !== false,
                contact_phone: data.contact_phone || "",
            });
            // Preselect the picker from stored canonical IDs; legacy
            // name-only listings resolve through alias search.
            setEditCountry((data.country_code || "").toUpperCase() || null);
            if (data.lat && data.lng) pinManualRef.current = true;
            const storedId = data.location_id || data.district_id
                || data.city_id || data.region_id;
            const cc = (data.country_code || activeCountryCode || "SA").toUpperCase();
            const preselect = storedId
                ? fetchSelectionById(storedId, cc, lang)
                : resolveLegacySelection(cc, data.city, data.district, lang);
            preselect.then((selection) => {
                if (selection && Object.keys(selection).length) {
                    setForm((f) => ({ ...f, location: selection }));
                }
            }).catch(() => {});
        }).catch(() => toast.error(tr("تعذر تحميل الإعلان")));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editId]);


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

    useEffect(() => {
        if (editId || !user?.city) return;
        setForm((f) => (f.city ? f : { ...f, city: user.city }));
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
    }, [user, editId]);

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
        setForm((f) => ({ ...f, city: "", district: "", location: {}, lat: null, lng: null }));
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
                    setForm((f) => ({ ...f, category: k }));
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
                    setForm((f) => f.category ? f : { ...f, category: data.category });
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

    const xhrUpload = (url, formData, onProgress) =>
        new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open("POST", url);
            xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
            xhr.onload = () => { try { resolve(JSON.parse(xhr.responseText)); } catch (err) { reject(err); } };
            xhr.onerror = () => reject(new Error("network"));
            xhr.send(formData);
        });

    const uploadImage = async (file, onProgress) => {
        // 1. Validate
        if (file.size > MAX_IMAGE_BYTES) throw new Error(tr("الصورة أكبر من 15 ميجابايت"));
        // 2. Compress (Web Worker → no UI freeze). Output is WebP when possible.
        let compressed = file;
        try {
            compressed = await imageCompression(file, {
                maxSizeMB: 1.5,
                maxWidthOrHeight: 1920,
                useWebWorker: true,
                fileType: "image/webp",
                initialQuality: 0.82,
            });
        } catch (_) {
            // Compression failed (e.g., HEIC on some browsers). Fall back to original.
            compressed = file;
        }
        // 3. Get signed upload params from backend
        const { data: sig } = await api.get("/cloudinary/signature", { params: { resource_type: "image", folder: "listings" } });
        const fd = new FormData();
        fd.append("file", compressed);
        fd.append("api_key", sig.api_key);
        fd.append("timestamp", sig.timestamp);
        fd.append("signature", sig.signature);
        fd.append("folder", sig.folder);
        // 4. XHR upload with progress
        const out = await xhrUpload(`https://api.cloudinary.com/v1_1/${sig.cloud_name}/image/upload`, fd, onProgress);
        return out.secure_url;
    };

    const uploadVideo = async (file, onProgress) => {
        if (file.size > MAX_VIDEO_BYTES) throw new Error(tr("الفيديو أكبر من 60 ميجابايت"));
        const { data: sig } = await api.get("/cloudinary/signature", { params: { resource_type: "video", folder: "listings" } });
        const fd = new FormData();
        fd.append("file", file);
        fd.append("api_key", sig.api_key);
        fd.append("timestamp", sig.timestamp);
        fd.append("signature", sig.signature);
        fd.append("folder", sig.folder);
        const out = await xhrUpload(`https://api.cloudinary.com/v1_1/${sig.cloud_name}/video/upload`, fd, onProgress);
        return out.secure_url;
    };

    const uploadModel3D = async (file, onProgress) => {
        if (file.size > MAX_MODEL_BYTES) throw new Error(tr("ملف 3D أكبر من 80 ميجابايت"));
        const { data: sig } = await api.get("/cloudinary/signature", { params: { resource_type: "raw", folder: "listings" } });
        const fd = new FormData(); fd.append("file", file); fd.append("api_key", sig.api_key); fd.append("timestamp", sig.timestamp); fd.append("signature", sig.signature); fd.append("folder", sig.folder);
        const out = await xhrUpload(`https://api.cloudinary.com/v1_1/${sig.cloud_name}/raw/upload`, fd, onProgress);
        return out.secure_url;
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
        }));
        setUploads((u) => [...u, ...seeds]);
        setBusy(true);
        // 🚀 Parallel — Promise.all so 5 photos go in 5 lanes, not one after another.
        const results = await Promise.all(seeds.map(async (seed, idx) => {
            const file = arr[idx];
            const setProg = (p) => setUploads((u) => u.map((it) => it.id === seed.id ? { ...it, progress: p } : it));
            try {
                const url = type === "image"
                    ? await uploadImage(file, setProg)
                    : type === "video" ? await uploadVideo(file, setProg) : await uploadModel3D(file, setProg);
                setUploads((u) => u.map((it) => it.id === seed.id ? { ...it, progress: 100, status: "done", url } : it));
                return url;
            } catch (e) {
                setUploads((u) => u.map((it) => it.id === seed.id ? { ...it, status: "error", error: e?.message || "failed" } : it));
                return null;
            }
        }));
        const okUrls = results.filter(Boolean);
        if (okUrls.length) {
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


    const validateSpecializedFields = () => {
        // Taxonomy-driven (Phase 1): mirror the server rule — applicable,
        // visible required fields on create; auctions exempt (auction
        // submission shape is normalized server-side).
        if (editId || !cat || form.category === "auctions" || form.custom_fields?.is_story) return null;
        if (form.category !== "jobs" && cat.subcategories?.length && !form.subcategory) {
            return `${tr("حقل مطلوب:")} ${tr("الفئة الفرعية")}`;
        }
        const missing = firstMissingRequired(cat, form.subcategory, form.custom_fields || {});
        if (missing) return `${tr("حقل مطلوب:")} ${pickLabel(missing)}`;
        return null;
    };

    const previewDiscovery = async () => {
        setDiscoveryBusy(true);
        try {
            const { data } = await api.post("/listings/discovery-preview", {
                title: form.title || "",
                description: form.description || "",
                price: form.price ? parseFloat(form.price) : null,
                category: form.category || "",
                city: form.city || "",
                district: form.district || null,
                custom_fields: form.custom_fields || {},
                images: form.images || [],
                post_type: form.post_type || null,
            });
            setDiscovery(data || null);
        } catch (e) {
            setErr(formatApiError(e.response?.data?.detail) || e.message || tr("تعذر تقييم جاهزية الظهور"));
        } finally {
            setDiscoveryBusy(false);
        }
    };

    const submit = async () => {
        setErr("");
        const specializedError = validateSpecializedFields();
        if (specializedError) { setErr(specializedError); return; }
        if (form.show_phone && form.contact_phone) {
            const customDigits = form.contact_phone.replace(/\D/g, "");
            if (customDigits.length < 6) {
                setErr(tr("أدخل رقم تواصل صحيحًا أو اختر رقم حسابي"));
                return;
            }
        }
        setBusy(true);
        try {
            const submitFields = { ...(form.custom_fields || {}) };
            if (form.category === "auctions") {
                if (form.price) submitFields.starting_bid = parseFloat(form.price);
                if (submitFields.min_increment) submitFields.bid_increment = submitFields.min_increment;
                if (submitFields.end_date) submitFields.end_time = submitFields.end_date;
                // custom_date means "use end_time"; the server duration
                // parser only accepts preset durations.
                if (submitFields.auction_duration === "custom_date") delete submitFields.auction_duration;
            }
            const { location: _locationSelection, ...formRest } = form;
            const payload = {
                ...formRest,
                // Canonical location IDs (Phase 2); city/district name
                // snapshots ride along and are re-derived server-side.
                ...selectionToIds(form.location),
                // Empty selection = legacy name-only flow: keep form names.
                ...(Object.keys(form.location || {}).length
                    ? selectionNames(form.location) : {}),
                custom_fields: submitFields,
                price: form.price ? parseFloat(form.price) : null,
                country_code: activeCountryCode || undefined,  // STRICT: post in active country
                contact_phone_source: form.show_phone ? (form.contact_phone ? "custom" : "account") : null,
                contact_phone: form.show_phone && form.contact_phone ? form.contact_phone : "",
            };
            if (editId) {
                const { data } = await api.put(`/listings/${editId}`, payload);
                api.delete("/users/me/draft-listing").catch(() => {});
                nav(`/listing/${data.id}`);
            } else {
                const { data } = await api.post("/listings", payload);
                api.delete("/users/me/draft-listing").catch(() => {});
                nav(`/listing/${data.id}`);
            }
        } catch (e) {
            setErr(formatApiError(e.response?.data?.detail) || e.message || "فشل النشر");
        } finally { setBusy(false); }
    };

    // Save a lightweight draft snapshot whenever the user makes meaningful progress
    // in Step 2. If they leave without publishing, the backend worker will nudge
    // them with a push notification after ~10 minutes. Debounced to avoid spam.
    useEffect(() => {
        if (editId) return;            // editing existing — no draft tracking
        if (step !== 2) return;
        if (!form.title && !form.category) return;
        const tid = setTimeout(() => {
            api.post("/users/me/draft-listing", {
                title: form.title || "",
                category: form.category || "",
                city: form.city || "",
                price: form.price ? parseFloat(form.price) : null,
                images_count: (form.images || []).length,
            }).catch(() => {});
        }, 1500);
        return () => clearTimeout(tid);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [step, form.title, form.category, form.city, form.price, form.images]);

    const aiSuggestPrice = async () => {
        try {
            const { data } = await api.post("/ai/price-suggest", {
                category: form.category,
                custom_fields: form.custom_fields,
                title: form.title,
                country_code: user?.country_code,
            });
            if (data.suggested_min) {
                setForm((f) => ({ ...f, price: String(Math.round((data.suggested_min + data.suggested_max) / 2)) }));
                toast.success(data.note, { description: `${tr("نطاق السوق")}: ${data.suggested_min.toLocaleString()} - ${data.suggested_max.toLocaleString()}` });
            } else {
                toast.info(data.note || tr("لا توجد بيانات كافية"));
            }
        } catch (_) { toast.error(tr("تعذر اقتراح السعر")); }
    };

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
                        setGeoMsg(`✓ ${tr("تم اقتراح:")} ${leaf.name} ${tr("(يمكنك تغييرها)")}`);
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
                        setGeoMsg(`✓ ${tr("تم اقتراح:")} ${data.city}${data.district ? " — " + data.district : ""} ${tr("(يمكنك تغييرها)")}`);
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
            const { data } = await api.post("/ai/listing-autofill", { image_base64: dataUrl });
            const midPrice = data.suggested_price_min && data.suggested_price_max
                ? Math.round((data.suggested_price_min + data.suggested_price_max) / 2)
                : "";
            setForm((f) => ({
                ...f,
                category: data.category_key || f.category,
                title: data.title || f.title,
                description: data.description || f.description,
                price: midPrice ? String(midPrice) : f.price,
                images: imageUrl ? [imageUrl, ...f.images] : f.images,
            }));
            setStep(2);
            toast.success(tr("✨ تم تعبئة الإعلان بالذكاء الاصطناعي! راجع التفاصيل وعدّل ما تشاء."));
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
            const midPrice = data.suggested_price_min && data.suggested_price_max
                ? Math.round((data.suggested_price_min + data.suggested_price_max) / 2)
                : "";
            setForm((f) => ({
                ...f,
                category: data.category_key || f.category,
                title: data.title || f.title,
                description: data.description || f.description,
                price: midPrice ? String(midPrice) : f.price,
                videos: videoUrl ? [videoUrl, ...f.videos] : f.videos,
                images: coverUrl ? [coverUrl, ...f.images] : f.images,
            }));
            setStep(2);
            toast.success(tr("✨ تم إنشاء الإعلان من الفيديو! راجع التفاصيل وعدّل ما تشاء."));
        } catch (e) {
            setErr(formatApiError(e.response?.data?.detail) || tr("فشل تحليل الفيديو بالذكاء الاصطناعي"));
        } finally { setAiBusy(false); }
    };

    // Taxonomy fields box (Phase 1): title/icon per category preserve the
    // old Details Box look; field definitions come from the backend.
    const TAXONOMY_BOX_TITLES = {
        cars: ["🚗", tr("تفاصيل السيارة")], phones: ["📱", tr("تفاصيل الجوال")],
        furniture: ["🛋️", tr("تفاصيل الأثاث")], electronics: ["⚡", tr("تفاصيل الجهاز")],
        jobs: ["💼", tr("تفاصيل الوظيفة")], realestate: ["🏠", tr("تفاصيل العقار")],
        auctions: ["🏷️", tr("تفاصيل المزاد")], services: ["🛠️", tr("تفاصيل الخدمة")],
        livestock: ["🐄", tr("تفاصيل الحيوان")], equipment: ["🏗️", tr("تفاصيل المعدات")],
    };
    const taxonomyBox = (extraProps = {}) => {
        if (!cat) return null;
        const [icon, titleKey] = TAXONOMY_BOX_TITLES[form.category] || ["🏷️", null];
        const priceInside = ["realestate", "livestock", "equipment", "auctions"].includes(form.category);
        return (
            <TaxonomyFields
                category={cat}
                subcategory={form.subcategory}
                value={form.custom_fields}
                onChange={(patch) => setForm({ ...form, custom_fields: { ...form.custom_fields, ...patch } })}
                tr={tr}
                lang={lang}
                excludeKeys={["jobs", "services"].includes(form.category)
                    ? ["post_type"]
                    : form.category === "auctions" ? ["starting_bid"] : []}
                icon={icon}
                title={titleKey || pickName(cat)}
                priceCell={priceInside ? (
                    <label className="block">
                        <span className="block text-[10px] font-arabic font-bold text-[var(--text-muted)] mb-1">
                            {form.category === "auctions" ? tr("سعر البداية") : t("price")} <span className="text-red-500">*</span>
                        </span>
                        <div className="relative">
                            <input
                                type="number" inputMode="numeric" value={form.price}
                                onChange={(e) => setForm({ ...form, price: e.target.value })}
                                data-testid="post-price"
                                className="w-full bg-[var(--surface-elevated)] rounded-xl px-2 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-latin font-bold pe-10"
                            />
                            <span className="absolute end-2 top-1/2 -translate-y-1/2 text-[10px] font-bold text-[var(--primary)] pointer-events-none">{country?.currency || tr("ر.س")}</span>
                        </div>
                    </label>
                ) : null}
                {...extraProps}
            />
        );
    };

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
                    <span className="absolute end-2 top-1/2 -translate-y-1/2 text-[10px] font-bold text-[var(--primary)] pointer-events-none">{country?.currency || tr("ر.س")}</span>
                </div>
                {hint && <span className="block text-[9px] font-arabic-body text-[var(--text-muted)] mt-1">{hint}</span>}
            </label>
        );
        return (
            <>
                {numCell(tr("السعر الاحتياطي (سري)"), "reserve_price", tr("لن يُباع تحته"))}
                {numCell(tr("اشتر الآن (Buy Now)"), "buy_now_price", buyNowNum > 0 ? "⚡ " + tr("سيُبرز في الكرت") : null)}
                {(incrementTooLow || buyNowBelowStart) && (
                    <div className="col-span-2 text-[10px] font-arabic-body text-amber-600 dark:text-amber-400 space-y-0.5" data-testid="auc-validation">
                        {incrementTooLow && <div>⚠️ {tr("أقل زيادة منخفضة جداً (يفضّل 1% من سعر البداية أو أعلى)")}</div>}
                        {buyNowBelowStart && <div>⚠️ {tr("سعر «اشتر الآن» يجب أن يكون أعلى من سعر البداية")}</div>}
                    </div>
                )}
            </>
        );
    };

    const canNext = () => {
        // Step 1 auto-advances on card click; skip the "category required" gate here.
        if (step === 1) return true;
        if (step === 2) return form.title && form.description && form.city;
        return true;
    };

    return (
        <div className="max-w-4xl mx-auto px-3 sm:px-6 py-6 pb-24">
            <div className="mb-6">
                <h1 className="font-arabic font-black text-2xl sm:text-3xl text-[var(--text)] mb-2">{t("post_title")}</h1>
                <div className="flex items-center gap-2">
                    {[1, 2, 3, 4].map((n) => (
                        <div key={n} className="flex-1 flex items-center gap-2">
                            <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-xs font-arabic transition-all ${step >= n ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "bg-[var(--surface-elevated)] text-[var(--text-muted)]"}`}>
                                {step > n ? <Check className="w-4 h-4" /> : n}
                            </div>
                            {n < 4 && <div className={`flex-1 h-0.5 transition-all ${step > n ? "bg-[var(--primary)]" : "bg-[var(--border)]"}`}></div>}
                        </div>
                    ))}
                </div>
                <div className="text-xs text-[var(--text-muted)] mt-2 font-arabic-body">
                    {step === 1 && tr("الخطوة 1: اختر الفئة المناسبة لإعلانك")}
                    {step === 2 && tr("الخطوة 2: أضف التفاصيل والمواصفات")}
                    {step === 3 && tr("الخطوة 3: ارفع الصور والفيديو")}
                    {step === 4 && tr("الخطوة 4: حدد الموقع وأكّد النشر")}
                </div>
            </div>

            {err && <div className="bg-red-50 dark:bg-red-900/20 text-red-600 text-sm rounded-xl p-3 mb-4 font-arabic-body">{err}</div>}

            {/* Step 1: Category */}
            {step === 1 && (
                <div className="bg-[var(--surface)] rounded-3xl p-5 border border-[var(--border)]">
                    {/* Sell with AI - hero CTA */}
                    <label data-testid="sell-with-ai-btn" className={`block relative overflow-hidden rounded-2xl border-2 border-[#4FB6E6] bg-gradient-to-br from-[#4FB6E6]/15 to-[#D4AF37]/10 p-4 mb-5 cursor-pointer hover:shadow-lg hover:scale-[1.01] transition-all ${aiBusy ? "pointer-events-none opacity-70" : ""}`}>
                        <input type="file" accept="image/*" className="hidden" onChange={(e) => sellWithAI(e.target.files?.[0])} />
                        <div className="flex items-center gap-3">
                            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#4FB6E6] to-[#2196D9] flex items-center justify-center shrink-0 shadow-lg">
                                {aiBusy ? <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div> : <Sparkle className="w-6 h-6 text-white" />}
                            </div>
                            <div className="flex-1">
                                <div className="font-arabic font-black text-base text-[var(--text)] flex items-center gap-1.5">
                                    {tr("بِع بالذكاء الاصطناعي")} <span className="bg-[#D4AF37] text-white text-[9px] px-1.5 py-0.5 rounded-full font-bold">AI</span>
                                </div>
                                <div className="font-arabic-body text-xs text-[var(--text-muted)] mt-0.5">
                                    {aiBusy ? tr("جارٍ تحليل الصورة...") : tr("ارفع صورة المنتج وسنُعبّئ العنوان والوصف والسعر تلقائياً")}
                                </div>
                            </div>
                            <CameraIcon className="w-6 h-6 text-[#4FB6E6] shrink-0" />
                        </div>
                    </label>

                    <label data-testid="sell-with-ai-video-btn" className={`block relative overflow-hidden rounded-2xl border-2 border-[#D4AF37] bg-gradient-to-br from-[#D4AF37]/15 to-[#4FB6E6]/10 p-4 mb-5 cursor-pointer hover:shadow-lg hover:scale-[1.01] transition-all ${aiBusy ? "pointer-events-none opacity-70" : ""}`}>
                        <input type="file" accept="video/*" className="hidden" onChange={(e) => sellWithAIVideo(e.target.files?.[0])} />
                        <div className="flex items-center gap-3">
                            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#D4AF37] to-[#B8912A] flex items-center justify-center shrink-0 shadow-lg">
                                {aiBusy ? <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div> : <Video className="w-6 h-6 text-white" />}
                            </div>
                            <div className="flex-1">
                                <div className="font-arabic font-black text-base text-[var(--text)] flex items-center gap-1.5">
                                    {tr("بِع بفيديو قصير")} <span className="bg-[#D4AF37] text-white text-[9px] px-1.5 py-0.5 rounded-full font-bold">AI</span>
                                </div>
                                <div className="font-arabic-body text-xs text-[var(--text-muted)] mt-0.5">
                                    {aiBusy ? tr("جارٍ تحليل الفيديو...") : tr("ارفع فيديو للمنتج وسنستخرج منه العنوان والوصف والسعر تلقائيًا")}
                                </div>
                            </div>
                            <Video className="w-6 h-6 text-[#D4AF37] shrink-0" />
                        </div>
                    </label>

                    {/* Main actions per user spec:
                        1) Big "Add Listing" with "كل الفئات" subtitle  → goes to Step 2 to pick category
                        2) Row of 2 big cards: نشر ستوري + إنشاء مزاد
                        3) Row of 2 cards: وظائف + خدمات
                    */}
                    <h2 className="font-arabic font-black text-lg text-[var(--text)] mb-3 flex items-center gap-2">
                        <Sparkles className="w-4 h-4 text-[var(--accent)]" /> {tr("ماذا تريد أن تنشر؟")}
                    </h2>

                    {/* Primary CTA: Add Listing (full width) */}
                    <button
                        type="button"
                        data-testid="entry-listing"
                        onClick={() => { setForm({ ...form, custom_fields: {} }); setStep(2); }}
                        className="w-full mb-3 relative overflow-hidden rounded-2xl border-2 border-[var(--primary)]/60 bg-gradient-to-br from-blue-100 to-blue-50 dark:from-blue-900/30 dark:to-blue-900/10 p-5 text-start hover:scale-[1.01] hover:shadow-lg transition-all"
                    >
                        <div className="flex items-center gap-4">
                            <div className="w-14 h-14 rounded-2xl bg-white/80 dark:bg-black/30 flex items-center justify-center shadow-sm shrink-0">
                                <Megaphone className="w-7 h-7 text-blue-600" />
                            </div>
                            <div className="flex-1 min-w-0">
                                <h3 className="font-arabic font-black text-lg text-blue-700 dark:text-blue-300">{tr("إضافة إعلان")}</h3>
                                <p className="text-xs text-[var(--text-muted)] font-arabic-body mt-0.5">{tr("كل الفئات — سيارات • عقارات • إلكترونيات • أثاث • أزياء ...")}</p>
                            </div>
                            <ChevronLeft className="w-5 h-5 text-blue-600 shrink-0" />
                        </div>
                    </button>

                    {/* Row 1: Story + Auction */}
                    <div className="grid grid-cols-2 gap-3 mb-3">
                        <button
                            type="button"
                            data-testid="entry-story"
                            onClick={() => { setForm({ ...form, subcategory: "story", custom_fields: { is_story: true } }); setStep(2); }}
                            className="relative overflow-hidden rounded-2xl border-2 border-pink-400/60 bg-gradient-to-br from-pink-100 to-rose-50 dark:from-pink-900/30 dark:to-rose-900/10 p-4 text-start aspect-[5/4] flex flex-col justify-between hover:scale-[1.02] hover:shadow-lg transition-all"
                        >
                            <div className="w-11 h-11 rounded-2xl bg-white/70 dark:bg-black/30 flex items-center justify-center shadow-sm">
                                <Film className="w-6 h-6 text-pink-600" />
                            </div>
                            <div>
                                <h3 className="font-arabic font-black text-base text-pink-600">{tr("نشر ستوري")}</h3>
                                <p className="text-[11px] text-[var(--text-muted)] font-arabic-body line-clamp-1">{tr("فيديو قصير")}</p>
                            </div>
                        </button>

                        <button
                            type="button"
                            data-testid="entry-auction"
                            onClick={() => { setForm({ ...form, category: "auctions", subcategory: "", custom_fields: { is_auction: true } }); setStep(2); }}
                            className="relative overflow-hidden rounded-2xl border-2 border-amber-400/60 bg-gradient-to-br from-amber-100 to-yellow-50 dark:from-amber-900/30 dark:to-yellow-900/10 p-4 text-start aspect-[5/4] flex flex-col justify-between hover:scale-[1.02] hover:shadow-lg transition-all"
                        >
                            <div className="w-11 h-11 rounded-2xl bg-white/70 dark:bg-black/30 flex items-center justify-center shadow-sm">
                                <Gavel className="w-6 h-6 text-amber-600" />
                            </div>
                            <div>
                                <h3 className="font-arabic font-black text-base text-amber-600">{tr("إنشاء مزاد")}</h3>
                                <p className="text-[11px] text-[var(--text-muted)] font-arabic-body line-clamp-1">{tr("ابدأ مزايدة حية")}</p>
                            </div>
                        </button>
                    </div>

                    {/* Row 2: Jobs + Services */}
                    <div className="grid grid-cols-2 gap-3">
                        <button data-testid="quick-jobs" type="button" onClick={() => { setForm({ ...form, category: "jobs", subcategory: "", custom_fields: {} }); setStep(2); }}
                            className="relative overflow-hidden rounded-2xl p-4 border-2 border-[var(--border)] bg-gradient-to-br from-emerald-50 to-green-50 dark:from-emerald-900/20 dark:to-green-900/20 hover:border-emerald-400 text-start transition-all">
                            <Briefcase className="w-7 h-7 text-emerald-600 mb-2" />
                            <h3 className="font-arabic font-black text-base text-[var(--text)]">{tr("وظائف 💼")}</h3>
                            <p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("عرض وظيفة • طلب عمل")}</p>
                        </button>
                        <button data-testid="quick-services" type="button" onClick={() => { setForm({ ...form, category: "services", subcategory: "", custom_fields: {} }); setStep(2); }}
                            className="relative overflow-hidden rounded-2xl p-4 border-2 border-[var(--border)] bg-gradient-to-br from-orange-50 to-amber-50 dark:from-orange-900/20 dark:to-amber-900/20 hover:border-orange-400 text-start transition-all">
                            <Wrench className="w-7 h-7 text-orange-600 mb-2" />
                            <h3 className="font-arabic font-black text-base text-[var(--text)]">{tr("خدمات 🔧")}</h3>
                            <p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("سباك • كهربائي • نظافة • نقل ...")}</p>
                        </button>
                    </div>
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

                    <h2 className="font-arabic font-bold text-lg text-[var(--text)]">{t("listing_details")}</h2>

                    {/* ===== Services-only Listing Type selector at TOP =====
                        User explicitly requested this before title + description so the
                        intent (Offer vs Request) is the first decision. */}
                    {form.category === "services" && (
                        <div className="bg-gradient-to-br from-[var(--primary)]/10 to-[var(--accent)]/10 border-2 border-[var(--primary)]/30 rounded-2xl p-3" data-testid="services-post-type-top">
                            <label className="block text-sm font-arabic font-black text-[var(--text)] mb-2 text-center">
                                🔧 {tr("ما نوع الإعلان؟")}
                            </label>
                            <div className="grid grid-cols-2 gap-2">
                                <button
                                    type="button"
                                    data-testid="post-type-service-offer"
                                    onClick={() => setForm({ ...form, custom_fields: { ...form.custom_fields, post_type: "offer" } })}
                                    className={`rounded-xl py-3 px-3 font-arabic font-black text-sm border-2 transition-all ${["offer"].includes(form.custom_fields.post_type) ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}
                                >
                                    🟢 {tr("تقديم خدمة")}
                                    <div className="text-[10px] font-arabic-body font-normal opacity-80 mt-0.5">{tr("أنا مقدّم خدمة")}</div>
                                </button>
                                <button
                                    type="button"
                                    data-testid="post-type-service-request"
                                    onClick={() => setForm({ ...form, custom_fields: { ...form.custom_fields, post_type: "request" } })}
                                    className={`rounded-xl py-3 px-3 font-arabic font-black text-sm border-2 transition-all ${["request"].includes(form.custom_fields.post_type) ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}
                                >
                                    🔵 {tr("طلب خدمة")}
                                    <div className="text-[10px] font-arabic-body font-normal opacity-80 mt-0.5">{tr("أحتاج هذه الخدمة")}</div>
                                </button>
                            </div>
                        </div>
                    )}

                    {/* ===== Jobs-only Listing Type selector at TOP =====
                        Mirrors services. User explicitly requested at the very TOP
                        (before title) so the user decides Hiring vs Looking-for-Work first. */}
                    {form.category === "jobs" && (
                        <div className="bg-gradient-to-br from-[var(--primary)]/10 to-[var(--accent)]/10 border-2 border-[var(--primary)]/30 rounded-2xl p-3" data-testid="jobs-post-type-top">
                            <label className="block text-sm font-arabic font-black text-[var(--text)] mb-2 text-center">
                                💼 {tr("ما نوع الإعلان؟")}
                            </label>
                            <div className="grid grid-cols-2 gap-2">
                                <button
                                    type="button"
                                    data-testid="post-type-job-offer"
                                    onClick={() => setForm({ ...form, custom_fields: { ...form.custom_fields, post_type: "offer" }, subcategory: "job_offer" })}
                                    className={`rounded-xl py-3 px-3 font-arabic font-black text-sm border-2 transition-all ${["offer"].includes(form.custom_fields.post_type) ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}
                                >
                                    🟢 {tr("عرض وظيفة")}
                                    <div className="text-[10px] font-arabic-body font-normal opacity-80 mt-0.5">{tr("أنا أوظّف شخص")}</div>
                                </button>
                                <button
                                    type="button"
                                    data-testid="post-type-job-seeker"
                                    onClick={() => setForm({ ...form, custom_fields: { ...form.custom_fields, post_type: "seeker" }, subcategory: "job_seeker" })}
                                    className={`rounded-xl py-3 px-3 font-arabic font-black text-sm border-2 transition-all ${["seeker"].includes(form.custom_fields.post_type) ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}
                                >
                                    🔵 {tr("باحث عن عمل")}
                                    <div className="text-[10px] font-arabic-body font-normal opacity-80 mt-0.5">{tr("أنا أبحث عن وظيفة")}</div>
                                </button>
                            </div>
                        </div>
                    )}

                    {/* TITLE FIRST — so auto-suggest can fill the category dropdown below. */}
                    <div>
                        <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1.5">{t("title")} *</label>
                        <input data-testid="post-title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} maxLength={120} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" placeholder={tr("مثال: تويوتا كامري 2020 — وارد الخليج")} />
                    </div>

                    {/* Category dropdown — pre-filled by auto-suggest from the title above. */}
                    <div>
                        <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1.5">
                            {tr("التصنيف")} <span className="text-red-500">*</span>
                        </label>
                        <div className="relative">
                            <select
                                data-testid="category-dropdown"
                                value={form.category}
                                onChange={(e) => {
                                    const keep = {};
                                    for (const k of ["is_story", "is_auction", "is_deal", "model_3d_url"]) {
                                        if (form.custom_fields?.[k] !== undefined) keep[k] = form.custom_fields[k];
                                    }
                                    setForm({ ...form, category: e.target.value, subcategory: "", custom_fields: keep });
                                }}
                                className="w-full appearance-none bg-[var(--surface-elevated)] rounded-xl px-3 py-3 pr-10 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body cursor-pointer"
                            >
                                <option value="">{tr("— اختر التصنيف —")}</option>
                                {safeCategories.map((c) => (
                                    <option key={c.key} value={c.key}>{pickName(c)}</option>
                                ))}
                            </select>
                            <ChevronLeft className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-muted)] -rotate-90 pointer-events-none" />
                        </div>
                        {!form.category && form.title && form.title.length >= 4 && (
                            <p className="text-[11px] text-[var(--primary)] mt-1.5 font-arabic-body flex items-center gap-1">
                                <Sparkles className="w-3 h-3" /> {tr("سنقترح الفئة تلقائياً من العنوان أثناء الكتابة")}
                            </p>
                        )}
                        {form.category && (
                            <p className="text-[11px] text-emerald-600 mt-1.5 font-arabic-body flex items-center gap-1">
                                ✓ {tr("الفئة:")} <span className="font-bold">{pickName(categories.find((c) => c.key === form.category))}</span>
                            </p>
                        )}
                    </div>

                    {/* Subcategory (product type) from the taxonomy definition.
                        Jobs set it via the post-type buttons above instead. */}
                    {cat?.subcategories?.length > 0 && form.category !== "jobs" && (
                        <div>
                            <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1.5">
                                {tr("الفئة الفرعية")} <span className="text-red-500">*</span>
                            </label>
                            <select
                                data-testid="subcategory-dropdown"
                                value={form.subcategory || ""}
                                onChange={(e) => {
                                    const sub = e.target.value;
                                    const mirror = { services: "service_type", livestock: "animal_type", realestate: "property_type" }[form.category];
                                    setForm({
                                        ...form,
                                        subcategory: sub,
                                        custom_fields: mirror
                                            ? { ...form.custom_fields, [mirror]: sub }
                                            : form.custom_fields,
                                    });
                                }}
                                className="w-full appearance-none bg-[var(--surface-elevated)] rounded-xl px-3 py-3 pr-10 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body cursor-pointer"
                            >
                                <option value="">{tr("— اختر الفئة الفرعية —")}</option>
                                {cat.subcategories.map((sub) => (
                                    <option key={sub.key} value={sub.key}>{pickName(sub)}</option>
                                ))}
                            </select>
                        </div>
                    )}

                    {/* Cars taxonomy fields (brand>model>trim cascade) before description, as before. */}
                    {form.category === "cars" && taxonomyBox()}

                    <div>
                        <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1.5">{t("description")} *</label>
                        <textarea data-testid="post-description" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={4} className="w-full bg-[var(--surface-elevated)] rounded-xl px-3 py-2.5 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" placeholder={tr("اكتب وصفاً تفصيلياً...")} />
                    </div>

                    {/* Taxonomy fields for every non-cars category (jobs/realestate
                        render after the price block below, as before). */}
                    {form.category && !["cars", "jobs", "realestate"].includes(form.category) && (
                        form.category === "auctions"
                            ? taxonomyBox({ children: auctionExtras() })
                            : taxonomyBox()
                    )}
                    {form.category === "auctions" && (
                        <p className="text-[10px] font-arabic-body text-[var(--text-muted)]">{tr("مدة المزاد من يوم إلى 7 أيام كحد أقصى؛ وينتهي تلقائيًا ويُنقل إلى ملفك الشخصي.")}</p>
                    )}

                    {form.category !== "jobs" && form.category !== "services" && form.category !== "realestate" && form.category !== "auctions" && form.category !== "livestock" && form.category !== "equipment" && (
                        <div>
                            <label className="block text-sm font-arabic font-bold text-[var(--text)] mb-1.5">{t("price")}</label>
                            <div className="flex gap-2 items-stretch">
                                <div className="flex-1 min-w-0 relative">
                                    <input data-testid="post-price" type="number" inputMode="numeric" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} className="w-full bg-[var(--surface-elevated)] rounded-xl ps-4 pe-16 py-3 text-base border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-latin font-bold tracking-wider" placeholder={tr("اتركه فارغاً للسوم")} style={{ minHeight: "48px" }} />
                                    <span className="absolute end-3 top-1/2 -translate-y-1/2 text-sm font-bold text-[var(--primary)] font-arabic-body pointer-events-none whitespace-nowrap">{country?.currency || tr("ر.س")}</span>
                                </div>
                                <button type="button" data-testid="ai-price-btn" onClick={aiSuggestPrice} className="shrink-0 flex items-center gap-1 bg-gradient-to-r from-[var(--accent)] to-amber-400 text-[var(--secondary)] rounded-xl px-3 py-2.5 text-xs font-bold font-arabic" style={{ minHeight: "48px" }}>
                                    <Sparkle className="w-3.5 h-3.5" /> {t("ai_price_suggest")}
                                </button>
                            </div>
                            <p className="text-[10px] text-[var(--text-muted)] font-arabic-body mt-1.5">{tr("💡 يمكنك إدخال أرقام كبيرة بدون قلق — العملة تظهر داخل الحقل")}</p>
                        </div>
                    )}

                    {["jobs", "realestate"].includes(form.category) && taxonomyBox()}

                    <div>
                        <div className="flex items-center justify-between mb-1.5 gap-2 flex-wrap">
                            <label className="block text-sm font-arabic font-bold text-[var(--text)]">
                                {tr("المدينة")} <span className="text-red-500">*</span>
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
                                    : <><Locate className="w-3 h-3" /> {tr("📍 استخدم موقعي")}</>}
                            </button>
                        </div>
                        {geoMsg && (
                            <div className="text-[11px] font-arabic-body mb-2 px-2 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                                {geoMsg}
                            </div>
                        )}
                        <LocationPicker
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
                </div>
            )}

            {/* Step 3: Media */}
            {step === 3 && (
                <div className="bg-[var(--surface)] rounded-3xl p-5 border border-[var(--border)] space-y-4">
                    <h2 className="font-arabic font-bold text-lg text-[var(--text)]">{t("upload_media")}</h2>
                    <div className="grid grid-cols-3 gap-3">
                        <label className="cursor-pointer bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/10 rounded-2xl border-2 border-dashed border-[var(--border)] hover:border-[var(--primary)] py-6 flex flex-col items-center justify-center gap-2 transition-all">
                            <ImageIcon className="w-6 h-6 text-[var(--primary)]" />
                            <span className="font-arabic font-bold text-xs text-[var(--text)]">{t("gallery")}</span>
                            <input data-testid="upload-images" type="file" accept="image/*" multiple className="hidden" onChange={(e) => onFiles(e.target.files, "image")} disabled={busy} />
                        </label>
                        <label className="cursor-pointer bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/10 rounded-2xl border-2 border-dashed border-[var(--border)] hover:border-[var(--primary)] py-6 flex flex-col items-center justify-center gap-2 transition-all">
                            <CameraIcon className="w-6 h-6 text-[var(--primary)]" />
                            <span className="font-arabic font-bold text-xs text-[var(--text)]">{t("camera")}</span>
                            <input data-testid="capture-camera" type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => onFiles(e.target.files, "image")} disabled={busy} />
                        </label>
                        <label className="cursor-pointer bg-[var(--surface-elevated)] hover:bg-[var(--primary)]/10 rounded-2xl border-2 border-dashed border-[var(--border)] hover:border-[var(--primary)] py-6 flex flex-col items-center justify-center gap-2 transition-all">
                            <Video className="w-6 h-6 text-[var(--accent)]" />
                            <span className="font-arabic font-bold text-xs text-[var(--text)]">{tr("فيديو")}</span>
                            <input data-testid="upload-videos" type="file" accept="video/*" className="hidden" onChange={(e) => onFiles(e.target.files, "video")} disabled={busy} />
                        </label>
                        <label className="cursor-pointer bg-[var(--surface-elevated)] hover:bg-cyan-500/10 rounded-2xl border-2 border-dashed border-cyan-500/40 hover:border-cyan-500 py-6 flex flex-col items-center justify-center gap-2 transition-all">
                            <Icons.Box className="w-6 h-6 text-cyan-500" />
                            <span className="font-arabic font-bold text-xs text-[var(--text)]">{form.custom_fields?.model_3d_url ? tr("استبدال نموذج 3D") : tr("نموذج 3D")}</span>
                            <input data-testid="upload-model-3d" type="file" accept=".glb,.gltf,model/gltf-binary,model/gltf+json" className="hidden" onChange={(e) => onFiles(e.target.files, "model")} disabled={busy} />
                        </label>
                        {form.custom_fields?.model_3d_url && <button type="button" data-testid="remove-model-3d" onClick={() => setForm((f) => ({ ...f, custom_fields: { ...f.custom_fields, model_3d_url: "" } }))} className="col-span-2 sm:col-span-1 px-3 py-2 rounded-xl border border-red-300 text-red-600 font-arabic font-bold text-xs hover:bg-red-50">{tr("إزالة نموذج 3D")}</button>}
                    </div>
                    <div className="mt-3 rounded-2xl border border-cyan-500/30 bg-cyan-500/5 p-3 text-xs font-arabic-body text-[var(--text-muted)]">
                        <div className="font-arabic font-black text-[var(--text)] mb-1">{tr("لا تملك ملف GLB أو GLTF؟")}</div>
                        <p>{tr("حوّل صور المنتج أو الفيديو إلى نموذج 3D في خدمة خارجية، نزّل الملف بصيغة GLB ثم ارفعه هنا. جودة النموذج تعتمد على الصور؛ راجع شروط الخدمة والخصوصية قبل رفع الصور.")}</p>
                        <div className="flex flex-wrap gap-2 mt-2">
                            <a href="https://www.meshy.ai/features/image-to-3d" target="_blank" rel="noopener noreferrer" className="px-3 py-1.5 rounded-full bg-[var(--surface)] border border-[var(--border)] text-[var(--primary)] font-arabic font-bold">Meshy — Image to 3D</a>
                            <a href="https://poly.cam/tools/photogrammetry" target="_blank" rel="noopener noreferrer" className="px-3 py-1.5 rounded-full bg-[var(--surface)] border border-[var(--border)] text-[var(--primary)] font-arabic font-bold">Polycam — Photogrammetry</a>
                        </div>
                    </div>
                    {/* Per-file upload progress — replaces the generic busy spinner.
                        Shows live percentage from XHR upload events, including failed rows. */}
                    {uploads.length > 0 && (
                        <div data-testid="upload-progress-list" className="space-y-1.5">
                            {uploads.map((u) => (
                                <div key={u.id} className={`bg-[var(--surface-elevated)] rounded-xl px-3 py-2 border ${u.status === "error" ? "border-red-300" : u.status === "done" ? "border-emerald-300" : "border-[var(--border)]"}`}>
                                    <div className="flex items-center gap-2 mb-1">
                                        {u.type === "image" ? <ImageIcon className="w-3.5 h-3.5 text-[var(--text-muted)]" /> : <Video className="w-3.5 h-3.5 text-[var(--text-muted)]" />}
                                        <span className="font-arabic-body text-xs text-[var(--text)] truncate flex-1">{u.name}</span>
                                        <span className="font-latin font-bold text-[10px] tabular-nums" data-testid={`progress-${u.id}`}>
                                            {u.status === "error" ? tr("فشل") : u.status === "done" ? "✓" : `${u.progress}%`}
                                        </span>
                                    </div>
                                    <div className="h-1.5 bg-[var(--border)]/40 rounded-full overflow-hidden">
                                        <div
                                            className={`h-full rounded-full transition-all duration-200 ${u.status === "error" ? "bg-red-500" : u.status === "done" ? "bg-emerald-500" : "bg-[var(--primary)]"}`}
                                            style={{ width: `${u.status === "error" ? 100 : u.progress}%` }}
                                        />
                                    </div>
                                    {u.error && <div className="text-[10px] text-red-500 mt-1 font-arabic-body">{u.error}</div>}
                                </div>
                            ))}
                        </div>
                    )}
                    {form.images.length > 0 && (
                        <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                            {form.images.map((src, i) => (
                                <div key={i} className="relative aspect-square rounded-xl overflow-hidden border border-[var(--border)]">
                                    <img src={src} alt="" className="w-full h-full object-cover" />
                                    <button data-testid={`remove-img-${i}`} onClick={() => setForm({ ...form, images: form.images.filter((_, idx) => idx !== i) })} className="absolute top-1 right-1 w-6 h-6 bg-red-500 text-white rounded-full flex items-center justify-center"><X className="w-3 h-3" /></button>
                                </div>
                            ))}
                        </div>
                    )}
                    {form.videos.length > 0 && (
                        <div className="grid grid-cols-2 gap-2">
                            {form.videos.map((src, i) => (
                                <div key={i} className="relative aspect-video rounded-xl overflow-hidden border border-[var(--border)] bg-black">
                                    <video src={src} controls className="w-full h-full object-cover" />
                                    <button data-testid={`remove-vid-${i}`} onClick={() => setForm({ ...form, videos: form.videos.filter((_, idx) => idx !== i) })} className="absolute top-1 right-1 w-6 h-6 bg-red-500 text-white rounded-full flex items-center justify-center"><X className="w-3 h-3" /></button>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* Step 4: Location + Confirm */}
            {step === 4 && (
                <div className="bg-[var(--surface)] rounded-3xl p-5 border border-[var(--border)] space-y-4">
                    <div className="flex items-center justify-between gap-2">
                        <h2 className="font-arabic font-bold text-lg text-[var(--text)] flex items-center gap-2"><MapPin className="w-4 h-4 text-[var(--primary)]" />{tr(" حدد الموقع")}</h2>
                        <button type="button" data-testid="use-my-location-btn" onClick={() => {
                            if (!navigator.geolocation) { toast.error(tr("المتصفح لا يدعم تحديد الموقع")); return; }
                            navigator.geolocation.getCurrentPosition(
                                (pos) => { pinManualRef.current = true; setForm((f) => ({ ...f, lat: pos.coords.latitude, lng: pos.coords.longitude })); },
                                () => toast.error(tr("تعذر الوصول للموقع. تأكد من السماح بالموقع"))
                            );
                        }} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-3 py-1.5 text-xs font-bold flex items-center gap-1 font-arabic">
                            <Locate className="w-3.5 h-3.5" /> {t("use_my_location")}
                        </button>
                    </div>
                    <p className="text-xs text-[var(--text-muted)] font-arabic-body">{tr("اضغط على الخريطة أو استخدم زر الموقع الحالي")}</p>
                    <div className="h-64 sm:h-80 rounded-2xl overflow-hidden border border-[var(--border)]">
                        <MapContainer center={[form.lat || 24.7136, form.lng || 46.6753]} zoom={form.lat ? 14 : 6} className="w-full h-full">
                            <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" attribution='&copy; OpenStreetMap' />
                            <ClickHandler onClick={(latlng) => { pinManualRef.current = true; setForm((f) => ({ ...f, lat: latlng.lat, lng: latlng.lng })); }} />
                            {form.lat && <Marker position={[form.lat, form.lng]} />}
                        </MapContainer>
                    </div>
                    {form.lat && <div className="text-xs text-[var(--success)] font-arabic-body">{tr("✓ تم تحديد الموقع")}</div>}
                    <label className="flex items-center gap-2 cursor-pointer">
                        <input data-testid="show-phone-checkbox" type="checkbox" checked={form.show_phone} onChange={(e) => setForm({ ...form, show_phone: e.target.checked })} className="w-4 h-4 accent-[var(--primary)]" />
                        <span className="text-sm font-arabic-body text-[var(--text)]">{t("show_phone")}</span>
                    </label>

                    {/* Optional override phone for this listing (different from account phone).
                        Pre-fills the user's signup phone + shows the correct country code
                        placeholder based on the active country (NOT always +966). */}
                    {form.show_phone && (() => {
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
                        const useAccountPhone = () => { if (canUseAccountPhone) setForm({ ...form, contact_phone: "" }); };
                        const useOtherPhone = () => setForm({ ...form, contact_phone: dial + " " });
                        const usingOther = !!form.contact_phone;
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
                                        ✓ {tr("استخدم رقم حسابي")}
                                        {accountPhone && <div className="text-[10px] font-normal opacity-80 mt-0.5" dir="ltr">{accountPhone}</div>}
                                        {!canUseAccountPhone && <div className="text-[10px] font-normal opacity-80 mt-0.5">{tr("يلزم توثيق رقم الحساب أولاً")}</div>}
                                    </button>
                                    <button
                                        type="button"
                                        data-testid="use-other-phone-btn"
                                        onClick={useOtherPhone}
                                        className={`rounded-xl py-2.5 px-3 text-xs font-arabic font-bold border-2 transition-all ${usingOther ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface-elevated)] text-[var(--text)] border-[var(--border)]"}`}
                                    >
                                        ✎ {tr("استخدم رقم آخر")}
                                    </button>
                                </div>
                                {!canUseAccountPhone && !usingOther && <p className="text-xs font-arabic-body text-amber-700 dark:text-amber-300 mb-2">{tr("وثّق رقمك من الملف الشخصي أو اختر رقمًا مخصصًا لهذا الإعلان")}</p>}
                                {usingOther && (
                                    <div className="flex items-stretch gap-0">
                                        <select
                                            data-testid="contact-phone-dial-select"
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
                                        <input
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

                    <div className="bg-[var(--surface-elevated)] rounded-xl p-4 mt-4">
                        <h3 className="font-arabic font-bold text-sm text-[var(--text)] mb-2">{tr("ملخص الإعلان")}</h3>
                        <div className="text-sm font-arabic-body text-[var(--text-muted)] space-y-1">
                            <div>{tr("الفئة: ")}<span className="text-[var(--text)] font-bold">{pickName(cat)}</span></div>
                            <div>{tr("العنوان: ")}<span className="text-[var(--text)] font-bold">{form.title}</span></div>
                            <div>{tr("السعر: ")}<span className="text-[var(--text)] font-bold">{form.price ? `${Number(form.price).toLocaleString()} ${form.currency}` : "على السوم"}</span></div>
                            <div>{tr("المدينة: ")}<span className="text-[var(--text)] font-bold">{form.city}</span></div>
                            <div>{tr("الصور: ")}<span className="text-[var(--text)] font-bold">{form.images.length}</span></div>
                        </div>
                    </div>
                    {discovery && <DiscoveryReadinessCard discovery={discovery} t={t} />}
                </div>
            )}

            {/* Footer nav */}
            <div className="flex justify-between mt-6 sticky bottom-20 sm:bottom-6 bg-[var(--bg)]/80 backdrop-blur p-2 -mx-3 sm:mx-0 z-10">
                <button data-testid="step-back-btn" disabled={step === 1} onClick={() => setStep(step - 1)} className="px-5 py-2.5 rounded-full bg-[var(--surface-elevated)] text-[var(--text)] font-bold font-arabic disabled:opacity-40 flex items-center gap-1.5 text-sm">
                    <ChevronRight className="w-4 h-4" /> {t("back")}
                </button>
                {step < 4 ? (
                    <button data-testid="step-next-btn" disabled={!canNext()} onClick={() => setStep(step + 1)} className="px-6 py-2.5 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] font-bold font-arabic disabled:opacity-40 flex items-center gap-1.5 text-sm hover:bg-[var(--primary-hover)]">
                        {t("next")} <ChevronLeft className="w-4 h-4" />
                    </button>
                ) : (
                    <div className="flex items-center gap-2">
                        <button data-testid="discovery-preview-btn" type="button" disabled={discoveryBusy || busy} onClick={previewDiscovery} className="px-4 py-2.5 rounded-full border border-[var(--primary)] text-[var(--primary)] font-bold font-arabic disabled:opacity-40 flex items-center gap-1.5 text-sm">
                            <Sparkles className="w-4 h-4" /> {discoveryBusy ? tr("جاري التقييم...") : t("تقييم ظهور الإعلان")}
                        </button>
                        <button data-testid="submit-listing-btn" disabled={busy} onClick={submit} className="px-6 py-2.5 rounded-full bg-[var(--success)] text-white font-bold font-arabic disabled:opacity-40 flex items-center gap-1.5 text-sm hover:opacity-90">
                            <Check className="w-4 h-4" /> {busy ? t("loading") : t("publish")}
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}

function DiscoveryReadinessCard({ discovery, t }) {
    const score = Math.max(0, Math.min(100, Number(discovery?.quality_score || 0)));
    const tone = score >= 80 ? "text-emerald-600" : score >= 55 ? "text-amber-600" : "text-red-600";
    const labels = {
        title_present: "عنوان الإعلان", descriptive_title: "عنوان وصفي", description_present: "وصف كافٍ",
        location_present: "المدينة", image_present: "صورة", price_or_contact: "السعر أو وسيلة التواصل",
        category_fields_present: "المواصفات الخاصة بالفئة",
    };
    if (!discovery) return null;
    return (
        <section data-testid="discovery-readiness-card" className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-4 font-arabic-body">
            <div className="flex items-start gap-3">
                <Sparkles className="w-5 h-5 text-[var(--primary)] mt-0.5" />
                <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-3"><h3 className="font-arabic font-bold text-sm text-[var(--text)]">{t("جاهزية الظهور والاكتشاف")}</h3><span className={`text-2xl font-black tabular-nums ${tone}`}>{score}</span></div>
                    <p className="mt-1 text-xs text-[var(--text-muted)]">{t("تقييم من حقائق الإعلان الحالية فقط؛ لا يضمن ترتيبًا أو فهرسة.")}</p>
                    {!!discovery.missing?.length && <p className="mt-3 text-xs text-[var(--text)]"><strong>{t("أكمل هذه العناصر:")}</strong> {discovery.missing.map((key) => t(labels[key] || key)).join(" · ")}</p>}
                    {!!discovery.facts?.length && <p className="mt-2 text-xs text-[var(--text-muted)]"><strong>{t("حقائق ستظهر للمستخدم ومحركات البحث:")}</strong> {discovery.facts.slice(0, 6).map((item) => `${t(item.label)}: ${item.value}`).join(" · ")}</p>}
                </div>
            </div>
        </section>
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
