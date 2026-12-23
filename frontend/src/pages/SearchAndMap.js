import { currencyLabelFor } from "../lib/currency";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { MapContainer, TileLayer, Marker, Popup, useMap, useMapEvents } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import L from "@/lib/leafletIcons";
import api from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { useI18n, tr } from "@/contexts/I18nContext";
import { useCountry } from "@/contexts/CountryContext";
import { useFeatureFlag } from "@/contexts/FeatureFlagsContext";
import ListingCard from "@/components/listings/ListingCard";
import TrustBadge from "@/components/listings/TrustBadge";
import LocationPicker from "@/components/LocationPicker";
import {
    selectionLeaf, selectionPathLabel, selectionNames,
    fetchSelectionById, resolveLegacySelection,
} from "@/lib/locationSelection";
import TaxonomyFilters, { cfParams, cfFromSearchParams } from "@/components/TaxonomyFilters";
import { LISTINGS_PAGE_LIMIT, listingPageState, nextListingPageParams, appendUniqueById } from "@/lib/cursorPaging";
import { zeroResultRecovery, normalizeRecentSearches, pushRecentSearch } from "@/lib/searchRecovery";
import { Search as SearchIcon, Mic, Image as ImageIcon, Loader2 } from "lucide-react";
import { toast } from "sonner";


// Category emoji map (mirrors web categories)
// ============================================================
// Category-specific SVG icons for map pins. Lucide-equivalent paths, inlined
// as 14px white glyphs so they render crisp at any DPR. Replaces flat emoji
// (emoji don't always render in Leaflet divIcon on Safari + old Android Chrome).
// Stroke=2 with linejoin=round matches the lucide-react aesthetic the rest
// of the app uses.
// ============================================================
const SVG_BASE = "stroke=\"white\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" fill=\"none\"";
const CATEGORY_SVG = {
    cars: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M19 17h2v-3.28a1.81 1.81 0 0 0-1.06-1.66l-1.66-.76l-1.21-1.95A1.94 1.94 0 0 0 15.39 8H8.61a2 2 0 0 0-1.7.95L5.71 11l-1.66.74A1.85 1.85 0 0 0 3 13.5V17h2"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/></svg>`,
    motors: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="18.5" cy="17.5" r="3.5"/><path d="M15 17.5h-5L8 11l4-3 4 6"/></svg>`,
    real_estate: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>`,
    apartments: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><rect width="16" height="20" x="4" y="2" rx="2"/><path d="M9 22v-4h6v4"/><path d="M8 6h.01M16 6h.01M12 6h.01M12 10h.01M12 14h.01M16 10h.01M16 14h.01M8 10h.01M8 14h.01"/></svg>`,
    electronics: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><rect width="14" height="20" x="5" y="2" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`,
    mobiles: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><rect width="14" height="20" x="5" y="2" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`,
    computers: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`,
    furniture: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M3 18v-6a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v6"/><path d="M2 21v-3a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v3"/><path d="M4 18h16"/></svg>`,
    fashion: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z"/></svg>`,
    jewelry: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><polygon points="6 3 18 3 22 9 12 22 2 9"/><line x1="11" y1="3" x2="8" y2="9"/><line x1="13" y1="3" x2="16" y2="9"/><line x1="2" y1="9" x2="22" y2="9"/></svg>`,
    jobs: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><rect width="20" height="14" x="2" y="7" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>`,
    services: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>`,
    sports: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><circle cx="12" cy="12" r="10"/><path d="m4.93 4.93 4.24 4.24M14.83 9.17l4.24-4.24M14.83 14.83l4.24 4.24M9.17 14.83l-4.24 4.24"/></svg>`,
    games: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><line x1="6" y1="11" x2="10" y2="11"/><line x1="8" y1="9" x2="8" y2="13"/><line x1="15" y1="12" x2="15.01" y2="12"/><line x1="18" y1="10" x2="18.01" y2="10"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258A4 4 0 0 0 17.32 5z"/></svg>`,
    books: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`,
    food: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M3 11h18M3 11l1 7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2l1-7"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
    pets: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><circle cx="11" cy="4" r="2"/><circle cx="18" cy="8" r="2"/><circle cx="20" cy="16" r="2"/><path d="M9 10a5 5 0 0 1 5 5v3.5a3.5 3.5 0 0 1-6.84 1.045Q6.52 17.48 4.46 16.84A3.5 3.5 0 0 1 5.5 10z"/></svg>`,
    baby: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><circle cx="12" cy="12" r="10"/><path d="M9 12h.01M15 12h.01M9.5 16a3.5 3.5 0 0 0 5 0"/></svg>`,
    beauty: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/></svg>`,
    industrial: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8l-7 5V8l-7 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2z"/></svg>`,
    agricultural: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M2 22c1.25-.987 2.27-1.975 3.9-2.2a5.56 5.56 0 0 1 3.8 1.5a4 4 0 0 0 6 0a5.5 5.5 0 0 1 3.3-1.5c1.71.06 3.13.74 4 2.2"/><path d="M2 16c1.25-.987 2.27-1.975 3.9-2.2a5.56 5.56 0 0 1 3.8 1.5a4 4 0 0 0 6 0a5.5 5.5 0 0 1 3.3-1.5c1.71.06 3.13.74 4 2.2"/><path d="M12 2v6M9 5l3 3 3-3"/></svg>`,
    art: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><circle cx="13.5" cy="6.5" r=".5" fill="white"/><circle cx="17.5" cy="10.5" r=".5" fill="white"/><circle cx="8.5" cy="7.5" r=".5" fill="white"/><circle cx="6.5" cy="12.5" r=".5" fill="white"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>`,
    auction: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="m14 13-7.5 7.5c-.83.83-2.17.83-3 0 0 0 0 0 0 0a2.12 2.12 0 0 1 0-3L11 10"/><path d="m16 16 6-6"/><path d="m8 8 6-6"/><path d="m9 7 8 8"/><path d="m21 11-8-8"/></svg>`,
    general: `<svg viewBox="0 0 24 24" width="16" height="16" ${SVG_BASE}><path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>`,
};

function svgForCategory(category) {
    return CATEGORY_SVG[category] || CATEGORY_SVG.general;
}

// Hologram pin: floating, glowing price chip + category SVG icon
function buildHologramIcon({ price, currency, category }) {
    const amount = Number(price);
    const hasPrice = Number.isFinite(amount) && amount > 0;
    const display = hasPrice ? amount.toLocaleString() : "★";
    const sub = hasPrice ? (currency || "") : (category || "—");
    const svg = svgForCategory(category);
    return L.divIcon({
        className: "hologram-pin-wrap",
        iconSize: [78, 78],
        iconAnchor: [39, 70],
        popupAnchor: [0, -64],
        html: `
          <div class="hologram-pin">
            <div class="hp-ring hp-ring-1"></div>
            <div class="hp-ring hp-ring-2"></div>
            <div class="hp-chip">
              <div class="hp-emoji" style="display:flex;align-items:center;justify-content:center;margin-bottom:2px">${svg}</div>
              <div class="hp-price">${display}</div>
              <div class="hp-curr">${sub}</div>
            </div>
            <div class="hp-stem"></div>
            <div class="hp-base"></div>
          </div>
        `,
    });
}

function buildMyLocationIcon() {
    return L.divIcon({
        className: "hologram-pin-wrap",
        iconSize: [40, 40],
        iconAnchor: [20, 20],
        html: `<div class="me-pin"><div class="me-core"></div><div class="me-pulse"></div></div>`,
    });
}

export function SearchPage() {
    const [searchParams, setSearchParams] = useSearchParams();
    const { user } = useAuth();
    const { country } = useCountry();
    const { t, tr, lang } = useI18n();
    const imageSearchEnabled = useFeatureFlag("image_search");
    const voiceSearchEnabled = useFeatureFlag("voice_search");
    const [q, setQ] = useState(searchParams.get("q") || "");
    const [results, setResults] = useState([]);
    const [fuzzy, setFuzzy] = useState(false);
    const [loading, setLoading] = useState(false);
    // Load-more paging: keyset next_cursor for newest/oldest, offset
    // ?page= fallback for other sorts / older backends (cursorPaging).
    const [page, setPage] = useState(1);
    const [nextCursor, setNextCursor] = useState(null);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const loadMoreInflightRef = useRef(false);
    // Params of the search currently on screen; load-more must page
    // that exact query, not half-typed filter state.
    const lastSearchParamsRef = useRef(null);
    const searchSeqRef = useRef(0);
    const [voiceActive, setVoiceActive] = useState(false);
    const [voiceMessage, setVoiceMessage] = useState("");
    const [imageBusy, setImageBusy] = useState(false);
    const imageInputRef = useRef(null);
    const voiceRecorderRef = useRef(null);
    const [showFilters, setShowFilters] = useState(false);
    const [sortBy, setSortBy] = useState(searchParams.get("sort") || "newest");
    const [days, setDays] = useState(searchParams.get("days") || "");
    const [minPrice, setMinPrice] = useState(searchParams.get("min") || "");
    const [maxPrice, setMaxPrice] = useState(searchParams.get("max") || "");
    const [locationFilter, setLocationFilter] = useState({});
    const initialLocationId = searchParams.get("location_id") || "";
    const initialCityName = searchParams.get("city") || "";
    const [categories, setCategories] = useState([]);
    const [categoryKey, setCategoryKey] = useState(searchParams.get("category") || "");
    const [subcategoryKey, setSubcategoryKey] = useState(searchParams.get("sub") || "");
    const [cfFilters, setCfFilters] = useState(() => cfFromSearchParams(searchParams));
    // Slice C trust filters (seller_type / verified_only / min_trust /
    // has_real_price / photo_only), deep-linkable like the rest.
    const [sellerType, setSellerType] = useState(searchParams.get("seller_type") || "");
    const [verifiedOnly, setVerifiedOnly] = useState(searchParams.get("verified_only") === "true");
    const [minTrust, setMinTrust] = useState(searchParams.get("min_trust") || "");
    const [hasRealPrice, setHasRealPrice] = useState(searchParams.get("has_real_price") === "true");
    const [photoOnly, setPhotoOnly] = useState(searchParams.get("photo_only") === "true");
    const [userLoc, setUserLoc] = useState(null);
    const [recentSearches, setRecentSearches] = useState([]);
    const recentKey = `hp_recent_searches_${country || "XX"}`;
    useEffect(() => {
        try { setRecentSearches(normalizeRecentSearches(window.localStorage.getItem(recentKey))); }
        catch (_) { setRecentSearches([]); }
    }, [recentKey]);
    const rememberSearch = (value) => {
        setRecentSearches((prev) => {
            const next = pushRecentSearch(prev, value);
            try { window.localStorage.setItem(recentKey, JSON.stringify(next)); } catch (_) { /* private mode */ }
            return next;
        });
    };
    const clearAllFilters = () => {
        setDays(""); setMinPrice(""); setMaxPrice(""); setCategoryKey("");
        setSubcategoryKey(""); setCfFilters({}); setSellerType("");
        setVerifiedOnly(false); setMinTrust(""); setHasRealPrice(false);
        setPhotoOnly(false); setLocationFilter({});
    };

    // Preselect from ?location_id= (canonical) or legacy ?city= name.
    const preselectedRef = useRef(false);
    useEffect(() => {
        if (!country || preselectedRef.current) return;
        preselectedRef.current = true;
        const preselect = initialLocationId
            ? fetchSelectionById(initialLocationId, country, lang)
            : initialCityName
                ? resolveLegacySelection(country, initialCityName, "", lang)
                : Promise.resolve({});
        preselect.then((selection) => {
            if (selection && Object.keys(selection).length) setLocationFilter(selection);
        }).catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [country]);

    // Country switch resets the location filter (isolation).
    const prevSearchCountryRef = useRef("");
    useEffect(() => {
        if (!country) return;
        const prev = prevSearchCountryRef.current;
        prevSearchCountryRef.current = country;
        if (prev && prev !== country) setLocationFilter({});
    }, [country]);

    useEffect(() => {
        api.get("/meta/categories", { params: { lang } })
            .then(({ data }) => setCategories(Array.isArray(data) ? data : []))
            .catch(() => setCategories([]));
    }, [lang, country]);

    useEffect(() => {
        if ((sortBy === "nearest" || sortBy === "farthest") && navigator?.geolocation) {
            navigator.geolocation.getCurrentPosition(
                (pos) => setUserLoc({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
                () => setUserLoc(null),
                { timeout: 4000 }
            );
        }
    }, [sortBy]);

    useEffect(() => {
        // Debounce search input by 300ms and cancel any previous in-flight request.
        const ctrl = new AbortController();
        const timer = setTimeout(async () => {
            setLoading(true);
            const seq = ++searchSeqRef.current;
            try {
                // Backend caps /listings at 20/page; asking for the cap
                // makes a full page recognisable for load-more.
                const params = { q: q || undefined, country_code: country || undefined, limit: LISTINGS_PAGE_LIMIT, sort: sortBy };
                if (days) params.days = days;
                if (categoryKey) params.category = categoryKey;
                if (categoryKey && subcategoryKey) params.subcategory = subcategoryKey;
                if (categoryKey) Object.assign(params, cfParams(cfFilters));
                if (minPrice) params.min_price = minPrice;
                if (maxPrice) params.max_price = maxPrice;
                if (sellerType) params.seller_type = sellerType;
                if (verifiedOnly) params.verified_only = true;
                if (minTrust) params.min_trust = minTrust;
                if (hasRealPrice) params.has_real_price = true;
                if (photoOnly) params.photo_only = true;
                // Canonical location filter by ID; the server expands to
                // descendants and dual-reads legacy name-only listings.
                const leaf = selectionLeaf(locationFilter);
                if (leaf?.id) params.location_id = leaf.id;
                if ((sortBy === "nearest" || sortBy === "farthest") && userLoc) {
                    params.lat = userLoc.lat;
                    params.lng = userLoc.lng;
                }
                const { data } = await api.get("/listings", { params, signal: ctrl.signal });
                if (seq !== searchSeqRef.current) return;
                const first = listingPageState(data);
                const nextItems = first.items;
                lastSearchParamsRef.current = params;
                setResults(nextItems);
                setPage(1);
                setNextCursor(first.nextCursor);
                setHasMore(first.hasMore);
                setFuzzy(Boolean(data?.fuzzy));
                // Log a search event so the smart-notif worker can re-engage the user
                // if they bounce. Fire-and-forget; ignore errors for guests / aborts.
                if (q && q.trim().length >= 2) {
                    rememberSearch(q);
                    api.post("/search/log", { query: q.trim(), country_code: country || undefined, results: nextItems.length }).catch(() => {});
                    if (nextItems.length === 0) {
                        // Dialect dictionary learning from empty search.
                        api.post("/search/empty", { term: q.trim(), result_count: 0 }).catch(() => {});
                    }
                    api.post("/users/me/search-event", {
                        query: q.trim(),
                        city: selectionNames(locationFilter).city || user?.city || "",
                        results_count: nextItems.length,
                    }).catch(() => {});
                }
            } catch (_) { /* ignore — search aborted or transient network */ } finally { setLoading(false); }
        }, 300);
        return () => { clearTimeout(timer); ctrl.abort(); };
    }, [q, user, sortBy, days, minPrice, maxPrice, userLoc, country, locationFilter, categoryKey, subcategoryKey, cfFilters, sellerType, verifiedOnly, minTrust, hasRealPrice, photoOnly]);

    const loadMoreResults = async () => {
        if (loading || loadingMore || !hasMore || loadMoreInflightRef.current) return;
        const base = lastSearchParamsRef.current;
        if (!base) return;
        loadMoreInflightRef.current = true;
        setLoadingMore(true);
        const seq = searchSeqRef.current;
        const usedCursor = nextCursor;
        try {
            const params = {
                ...base,
                ...nextListingPageParams({ cursor: usedCursor, page, sort: base.sort }),
            };
            const { data } = await api.get("/listings", { params });
            // A newer search replaced the results mid-flight: drop this page.
            if (seq !== searchSeqRef.current) return;
            const next = listingPageState(data, { loaded: results.length });
            setResults((prev) => appendUniqueById(prev, next.items));
            setPage(page + 1);
            setNextCursor(next.nextCursor);
            setHasMore(next.hasMore);
        } catch (_) {
            // Keep hasMore so the button retries; a rejected cursor
            // (422) falls back to offset paging on the next attempt.
            if (usedCursor && seq === searchSeqRef.current) setNextCursor(null);
        } finally {
            setLoadingMore(false);
            loadMoreInflightRef.current = false;
        }
    };

    const updateQueryFromAssist = (text) => {
        const query = String(text || "").trim();
        if (!query) return;
        setQ(query);
        setSearchParams({ q: query });
    };

    const transcribeBrowserRecording = async (blob) => {
        const form = new FormData();
        form.append("audio", blob, `web-search-${Date.now()}.webm`);
        const { data } = await api.post("/ai/transcribe", form);
        if (!data?.text) throw new Error("empty transcription");
        updateQueryFromAssist(data.text);
    };

    const toggleRecordedVoiceFallback = async () => {
        if (voiceRecorderRef.current) {
            voiceRecorderRef.current.stop();
            return;
        }
        if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
            setVoiceMessage(tr("المتصفح لا يدعم البحث الصوتي"));
            return;
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const chunks = [];
            const recorder = new MediaRecorder(stream);
            recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
            recorder.onstop = async () => {
                voiceRecorderRef.current = null;
                setVoiceMessage(tr("جارٍ تحويل الصوت إلى نص..."));
                try {
                    await transcribeBrowserRecording(new Blob(chunks, { type: recorder.mimeType || "audio/webm" }));
                    setVoiceMessage("");
                } catch (_) {
                    setVoiceMessage(tr("تعذر تحويل التسجيل إلى نص. حاول مرة أخرى."));
                } finally {
                    stream.getTracks().forEach((track) => track.stop());
                    setVoiceActive(false);
                }
            };
            voiceRecorderRef.current = recorder;
            setVoiceMessage(tr("جارٍ التسجيل... اضغط لإيقافه."));
            setVoiceActive(true);
            recorder.start();
        } catch (_) {
            setVoiceActive(false);
            setVoiceMessage(tr("تعذر الوصول إلى الميكروفون. تحقق من إذن المتصفح."));
        }
    };

    const startVoice = () => {
        if (!voiceSearchEnabled) return;
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) return toggleRecordedVoiceFallback();
        const locale = { ar: "ar-SA", en: "en-US", ur: "ur-PK", hi: "hi-IN", bn: "bn-BD", fr: "fr-FR" }[lang] || "ar-SA";
        const r = new SR();
        r.lang = locale;
        r.continuous = false;
        r.interimResults = false;
        setVoiceMessage(tr("جارٍ الاستماع..."));
        setVoiceActive(true);
        r.onresult = (e) => updateQueryFromAssist(e.results[0][0].transcript);
        r.onerror = () => setVoiceMessage(tr("تعذر التعرف على الصوت. حاول مرة أخرى."));
        r.onend = () => setVoiceActive(false);
        r.start();
    };

    const searchByImage = async (file) => {
        if (!file || imageBusy) return;
        if (!file.type?.startsWith("image/")) {
            toast.error(tr("اختر ملف صورة صالحًا"));
            return;
        }
        if (file.size > 5 * 1024 * 1024) {
            toast.error(tr("حجم الصورة يجب ألا يتجاوز 5 MB"));
            return;
        }
        setImageBusy(true);
        try {
            const imageBase64 = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(file);
            });
            const { data } = await api.post("/ai/image-search", { image_base64: imageBase64 });
            if (!data?.query) throw new Error("empty image query");
            updateQueryFromAssist(data.query);
        } catch (error) {
            toast.error(error?.response?.data?.detail || tr("تعذر تحليل الصورة؛ حاول مرة أخرى"));
        } finally {
            setImageBusy(false);
            if (imageInputRef.current) imageInputRef.current.value = "";
        }
    };

    return (
        <div className="max-w-7xl mx-auto px-3 sm:px-6 py-4 pb-24">
            <div className="bg-[var(--surface)] rounded-3xl p-4 border border-[var(--border)] mb-5 sticky top-20 z-30 backdrop-blur-xl">
                <div className="flex items-center bg-[var(--surface-elevated)] rounded-full px-4 py-2.5 border border-[var(--border)] focus-within:border-[var(--primary)]">
                    <SearchIcon className="w-4 h-4 text-[var(--text-muted)]" />
                    <input aria-label={t("search_placeholder")} data-testid="search-page-input" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && setSearchParams({ q })} placeholder={t("search_placeholder")} className="bg-transparent flex-1 min-w-0 mx-3 outline-none text-sm text-[var(--text)] font-arabic-body" />
                    {imageSearchEnabled && <>
                        <input ref={imageInputRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(event) => searchByImage(event.target.files?.[0])} />
                        <button type="button" data-testid="image-search-btn-page" onClick={() => imageInputRef.current?.click()} disabled={imageBusy} title={tr("البحث بالصورة")} aria-label={tr("البحث بالصورة")} className="text-[var(--text-muted)] hover:text-[var(--primary)] disabled:opacity-50">{imageBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" />}</button>
                    </>}
                    {voiceSearchEnabled && <button type="button" data-testid="voice-search-btn-page" onClick={startVoice} className={`me-2 p-2 -my-1 text-[var(--text-muted)] hover:text-[var(--primary)] ${voiceActive ? "animate-pulse text-[var(--danger)]" : ""}`} title={tr("البحث الصوتي")} aria-label={tr("البحث الصوتي")}><Mic className="w-4 h-4" /></button>}
                </div>
                {voiceMessage && <p className="mt-2 text-xs text-[var(--text-muted)] font-arabic-body">{voiceMessage}</p>}
                {!q && recentSearches.length > 0 && (
                    <div data-testid="recent-searches" className="mt-3 flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-arabic font-bold text-[var(--text-muted)]">{tr("عمليات بحث أخيرة")}</span>
                        {recentSearches.map((term) => (
                            <button key={term} type="button" onClick={() => { setQ(term); setSearchParams({ q: term }); }} className="min-h-11 px-3 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-xs font-arabic text-[var(--text)] hover:bg-[var(--primary)]/15">{term}</button>
                        ))}
                    </div>
                )}
                {/* Filter pills */}
                <div className="mt-3 flex flex-wrap gap-2 items-center">
                    <Link data-testid="search-map-link" to={`/map?${new URLSearchParams({ ...(q ? { q } : {}), ...(categoryKey ? { category: categoryKey } : {}), ...(subcategoryKey ? { sub: subcategoryKey } : {}) }).toString()}`} className="px-3 py-1.5 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-xs font-bold font-arabic text-[var(--text)] hover:bg-[var(--primary)]/15">{tr("عرض على الخريطة")}</Link>
                    <button data-testid="toggle-filters-btn" onClick={() => setShowFilters(s => !s)} className="px-3 py-1.5 rounded-full bg-[var(--primary)]/15 text-[var(--primary)] text-xs font-bold font-arabic hover:bg-[var(--primary)]/25">
                        {showFilters ? tr("إخفاء الفلاتر") : tr("الفلاتر")}
                    </button>
                    <select aria-label={tr("ترتيب النتائج")} data-testid="search-sort" value={sortBy} onChange={(e) => setSortBy(e.target.value)} className="px-3 py-1.5 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-xs text-[var(--text)] font-arabic">
                        <option value="newest">{tr("الأحدث")}</option>
                        <option value="oldest">{tr("الأقدم")}</option>
                        <option value="price_asc">{tr("الأرخص")}</option>
                        <option value="price_desc">{tr("الأغلى")}</option>
                        <option value="popular">{tr("الأكثر مشاهدة")}</option>
                        <option value="nearest">{tr("الأقرب")}</option>
                        <option value="farthest">{tr("الأبعد")}</option>
                    </select>
                    <select aria-label={tr("الفترة")} data-testid="search-days" value={days} onChange={(e) => setDays(e.target.value)} className="px-3 py-1.5 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-xs text-[var(--text)] font-arabic">
                        <option value="">{tr("كل الوقت")}</option>
                        <option value="1">{tr("آخر يوم")}</option>
                        <option value="7">{tr("آخر أسبوع")}</option>
                        <option value="30">{tr("آخر شهر")}</option>
                    </select>
                </div>
                {showFilters && (
                    <div data-testid="filter-panel" className="mt-3 space-y-3">
                        <div className="grid grid-cols-2 gap-2">
                            <input aria-label={tr("السعر من")} data-testid="filter-min" type="number" placeholder={tr("السعر من")} value={minPrice} onChange={(e) => setMinPrice(e.target.value)} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                            <input aria-label={tr("السعر إلى")} data-testid="filter-max" type="number" placeholder={tr("السعر إلى")} value={maxPrice} onChange={(e) => setMaxPrice(e.target.value)} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--primary)] font-arabic-body" />
                        </div>
                        {/* Slice C trust filters */}
                        <div data-testid="trust-filters" className="rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)]/60 p-3 space-y-2">
                            <div className="text-xs font-black font-arabic text-[var(--text)]">{tr("فلاتر الثقة")}</div>
                            <div className="grid grid-cols-2 gap-2">
                                <label className="text-[11px] font-arabic font-bold text-[var(--text-muted)] space-y-1">
                                    <span className="block">{tr("نوع البائع")}</span>
                                    <select data-testid="filter-seller-type" value={sellerType} onChange={(e) => setSellerType(e.target.value)} className="w-full bg-[var(--surface)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none font-arabic">
                                        <option value="">{tr("كل البائعين")}</option>
                                        <option value="individual">{tr("فرد")}</option>
                                        <option value="trader">{tr("تاجر")}</option>
                                    </select>
                                </label>
                                <label className="text-[11px] font-arabic font-bold text-[var(--text-muted)] space-y-1">
                                    <span className="block">{tr("الحد الأدنى لمستوى الثقة")}</span>
                                    <select data-testid="filter-min-trust" value={minTrust} onChange={(e) => setMinTrust(e.target.value)} className="w-full bg-[var(--surface)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none font-arabic">
                                        <option value="">{tr("أي مستوى ثقة")}</option>
                                        <option value="contact_verified">{tr("تواصل موثّق")}</option>
                                        <option value="established">{tr("بائع راسخ")}</option>
                                        <option value="trusted">{tr("بائع موثوق")}</option>
                                    </select>
                                </label>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                {[
                                    ["verified-only", verifiedOnly, setVerifiedOnly, tr("حساب موثّق فقط")],
                                    ["photo-only", photoOnly, setPhotoOnly, tr("إعلانات بصور فقط")],
                                    ["real-price", hasRealPrice, setHasRealPrice, tr("بأسعار حقيقية فقط")],
                                ].map(([key, value, setter, label]) => (
                                    <button key={key} type="button" data-testid={`filter-${key}`} aria-pressed={value} onClick={() => setter(!value)} className={`px-3 py-1.5 rounded-full border text-xs font-bold font-arabic ${value ? "bg-[var(--primary)] text-[var(--primary-fg)] border-[var(--primary)]" : "bg-[var(--surface)] text-[var(--text)] border-[var(--border)]"}`}>
                                        {label}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <select aria-label={tr("الفئة")} data-testid="search-category" value={categoryKey} onChange={(e) => { setCategoryKey(e.target.value); setSubcategoryKey(""); setCfFilters({}); }} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none font-arabic">
                                <option value="">{tr("كل الفئات")}</option>
                                {categories.filter((c) => c.key !== "all").map((c) => (
                                    <option key={c.key} value={c.key}>{c.name}</option>
                                ))}
                            </select>
                            <select aria-label={tr("الفئة الفرعية")} data-testid="search-subcategory" value={subcategoryKey} disabled={!categoryKey} onChange={(e) => setSubcategoryKey(e.target.value)} className="bg-[var(--surface-elevated)] rounded-xl px-3 py-2 text-sm border border-[var(--border)] text-[var(--text)] outline-none font-arabic disabled:opacity-60">
                                <option value="">{tr("الكل")}</option>
                                {(categories.find((c) => c.key === categoryKey)?.subcategories || []).map((sub) => (
                                    <option key={sub.key} value={sub.key}>{sub.name}</option>
                                ))}
                            </select>
                        </div>
                        {categoryKey && (
                            <TaxonomyFilters
                                category={categories.find((c) => c.key === categoryKey)}
                                subcategory={subcategoryKey}
                                value={cfFilters}
                                onChange={setCfFilters}
                                tr={tr}
                                lang={lang}
                            />
                        )}
                        {/* Canonical cascading location filter by ID */}
                        <LocationPicker country={country || "SA"} value={locationFilter} onChange={setLocationFilter} />
                        {Object.keys(locationFilter).length > 0 && (
                            <div className="flex items-center gap-2 flex-wrap">
                                <span data-testid="location-filter-chip" className="inline-flex items-center gap-1.5 rounded-full bg-[var(--primary)]/10 border border-[var(--primary)]/30 px-3 py-1 text-[11px] font-arabic font-bold text-[var(--text)]">
                                    {selectionPathLabel(locationFilter, lang)}
                                </span>
                                <button type="button" data-testid="clear-location-filter" onClick={() => setLocationFilter({})} className="text-[11px] font-arabic text-[var(--danger)] hover:underline">
                                    {tr("مسح فلتر الموقع")}
                                </button>
                            </div>
                        )}
                    </div>
                )}
            </div>

            <h2 className="font-arabic font-bold text-lg text-[var(--text)] mb-3">{q ? `نتائج: "${q}"` : "كل الإعلانات"} <span className="text-sm text-[var(--text-muted)]">({results.length})</span></h2>

            {fuzzy && q && results.length > 0 && (
                <div data-testid="fuzzy-match-banner" className="mb-3 px-4 py-2.5 bg-[var(--accent)]/10 border border-[var(--accent)]/30 rounded-2xl text-sm text-[var(--text)] font-arabic-body flex items-center gap-2">
                    <SearchIcon className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    <span>{tr("لم نجد نتائج مطابقة بالضبط، عرضنا نتائج مشابهة لـ")} <strong>&ldquo;{q}&rdquo;</strong></span>
                </div>
            )}

            {loading ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                    {Array.from({ length: 10 }).map((_, i) => <div key={i} className="aspect-[4/3] rounded-2xl bg-[var(--surface-elevated)] animate-pulse"></div>)}
                </div>
            ) : results.length === 0 ? (
                <div data-testid="zero-result-recovery" className="bg-[var(--surface)] rounded-2xl p-10 text-center border border-[var(--border)]">
                    <p className="text-[var(--text-muted)] font-arabic-body">{t("no_results")}</p>
                    <p className="mt-2 text-sm text-[var(--text-muted)] font-arabic-body">{tr("جرّب توسيع البحث أو فعّل تنبيهًا ليصلك جديد الإعلانات المطابقة")}</p>
                    <div className="mt-5 flex flex-wrap justify-center gap-2">
                        {zeroResultRecovery({ query: q, filters: { days, minPrice, maxPrice, categoryKey, subcategoryKey, sellerType, verifiedOnly, minTrust, hasRealPrice, photoOnly, locationFilter, cfFilters } }).map((action) => {
                            const cls = "min-h-11 inline-flex items-center px-4 rounded-full bg-[var(--surface-elevated)] border border-[var(--border)] text-sm font-arabic font-bold text-[var(--text)] hover:bg-[var(--primary)]/15";
                            if (action.id === "clear_filters") return <button key={action.id} type="button" data-testid="recovery-clear-filters" onClick={clearAllFilters} className={cls}>{tr("مسح كل الفلاتر")}</button>;
                            if (action.id === "broaden") return <button key={action.id} type="button" data-testid="recovery-broaden" onClick={() => { setQ(action.query); setSearchParams({ q: action.query }); }} className={cls}>{tr("وسّع البحث")}: {action.query}</button>;
                            if (action.id === "save_alert") return <Link key={action.id} data-testid="recovery-save-alert" to={user ? action.href : `/login?returnTo=${encodeURIComponent(action.href)}`} className={cls}>{tr("نبّهني عند توفر إعلان مطابق")}</Link>;
                            if (action.id === "buy_request") return <Link key={action.id} data-testid="recovery-buy-request" to={user ? action.href : `/login?returnTo=${encodeURIComponent(action.href)}`} className={cls}>{tr("انشر طلب شراء")}</Link>;
                            return <Link key={action.id} data-testid="recovery-browse-all" to={action.href} className={cls}>{tr("تصفح كل الإعلانات")}</Link>;
                        })}
                    </div>
                </div>
            ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
                    {results.map((l) => <ListingCard key={l.id} listing={l} compact showPriceAlert highlightQuery={q} />)}
                </div>
            )}
            {!loading && hasMore && results.length > 0 && (
                <div className="mt-5 text-center">
                    <button type="button" data-testid="search-load-more" onClick={loadMoreResults} disabled={loadingMore} className="rounded-full bg-[var(--primary)] text-[var(--primary-fg)] px-6 py-2.5 font-arabic font-bold text-sm disabled:opacity-50">
                        {loadingMore ? tr("جاري التحميل...") : tr("عرض المزيد")}
                    </button>
                </div>
            )}
        </div>
    );
}

function ClusterLayer({ items, onSelect }) {
    const map = useMap();
    const [zoom, setZoom] = useState(map.getZoom());
    useMapEvents({ zoomend: () => setZoom(map.getZoom()) });
    // Grid clustering (5B): cell shrinks as zoom grows; a cluster pin
    // shows the count and zooms in on tap, a single pin opens its card.
    const cell = zoom >= 14 ? 0 : 360 / Math.pow(2, zoom + 2);
    const groups = new Map();
    for (const it of items) {
        const lat = Number(it.lat), lng = Number(it.lng);
        const key = cell ? `${Math.floor(lat / cell)}:${Math.floor(lng / cell)}` : it.id;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(it);
    }
    return [...groups.entries()].map(([key, group]) => {
        const lat = group.reduce((a, i) => a + Number(i.lat), 0) / group.length;
        const lng = group.reduce((a, i) => a + Number(i.lng), 0) / group.length;
        if (group.length === 1) {
            const it = group[0];
            return (
                <Marker key={it.id} position={[lat, lng]} icon={buildHologramIcon({ price: it.price, currency: currencyLabelFor(it), category: it.category })} eventHandlers={{ click: () => onSelect(it) }}>
                    <Popup>
                        <div className="font-arabic" data-testid={`map-popup-${it.id}`}>
                            {it.images?.[0] && <img src={it.images[0]} alt={it.title || ""} width={320} height={96} decoding="async" className="w-full h-24 object-cover rounded-lg mb-2" loading="lazy" />}
                            <div className="font-bold text-sm">{it.title}</div>
                            {it.price != null && <div className="text-[var(--primary)] font-bold">{Number(it.price).toLocaleString()} {it.currency}</div>}
                            <div className="text-xs text-[var(--text-muted)]">{[it.city, it.district].filter(Boolean).join(" - ")}</div>
                            {it.seller_trust?.badge && <div className="mt-1"><TrustBadge trust={it.seller_trust} /></div>}
                            <Link to={`/listing/${it.id}`} className="text-xs text-[var(--primary)] underline">{tr("عرض الإعلان")}</Link>
                        </div>
                    </Popup>
                </Marker>
            );
        }
        const icon = L.divIcon({
            className: "hologram-pin-wrap",
            iconSize: [44, 44],
            iconAnchor: [22, 22],
            html: `<div style="width:44px;height:44px;border-radius:9999px;background:rgba(79,182,230,.9);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:900;border:2px solid #fff;box-shadow:0 4px 14px rgba(0,0,0,.3)">${group.length}</div>`,
        });
        return (
            <Marker key={key} position={[lat, lng]} icon={icon}
                eventHandlers={{ click: () => map.flyTo([lat, lng], Math.min(16, zoom + 2)) }} />
        );
    });
}

export function MapPage() {
    const { country } = useCountry();
    const { lang } = useI18n();
    const [searchParams] = useSearchParams();
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState("");
    const [myPos, setMyPos] = useState(null);
    const [categoryFilter, setCategoryFilter] = useState(searchParams.get("category") || "");
    const [query, setQuery] = useState(searchParams.get("q") || "");
    const [categories, setCategories] = useState([]);
    const subFilter = searchParams.get("sub") || "";
    const center = [24.7136, 46.6753];
    const safeItems = (Array.isArray(items) ? items : []).filter((it) => Number.isFinite(Number(it?.lat)) && Number.isFinite(Number(it?.lng)));

    useEffect(() => {
        api.get("/meta/categories", { params: { lang } })
            .then(({ data }) => setCategories(Array.isArray(data) ? data.filter((c) => c.key !== "all") : []))
            .catch(() => setCategories([]));
    }, [lang]);

    useEffect(() => {
        const timer = setTimeout(() => {
            const params = { limit: 500 };
            if (country) params.country_code = country;
            if (categoryFilter) params.category = categoryFilter;
            if (subFilter) params.subcategory = subFilter;
            if (query.trim()) params.q = query.trim();
            setLoading(true);
            setLoadError("");
            api.get("/listings/map/nearby", { params })
                .then(({ data }) => {
                    const next = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
                    setItems(next);
                    if (!Array.isArray(data) && !Array.isArray(data?.items)) setLoadError(tr("تعذر قراءة بيانات الخريطة"));
                })
                .catch(() => { setItems([]); setLoadError(tr("تعذر تحميل الإعلانات على الخريطة")); })
                .finally(() => setLoading(false));
        }, 350);
        return () => clearTimeout(timer);
    }, [country, categoryFilter, subFilter, query]);

    const locate = () => {
        if (!navigator.geolocation) { toast.error(tr("المتصفح لا يدعم تحديد الموقع")); return; }
        navigator.geolocation.getCurrentPosition(
            (pos) => setMyPos([pos.coords.latitude, pos.coords.longitude]),
            () => toast.error(tr("تعذر الوصول للموقع"))
        );
    };

    return (
        <div className="max-w-7xl mx-auto px-3 sm:px-6 py-4 pb-24">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h1 className="font-arabic font-black text-xl sm:text-2xl text-[var(--text)]">{tr("الإعلانات على الخريطة")} <span className="text-sm text-[var(--text-muted)]">({safeItems.length})</span></h1>
                <div className="flex flex-wrap items-center gap-2">
                    <input aria-label={tr("بحث في الخريطة...")} data-testid="map-search-input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr("بحث في الخريطة...")} className="bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] rounded-full px-3 py-2 text-xs font-arabic outline-none focus:border-[var(--primary)]" />
                    <select aria-label={tr("الفئة")} data-testid="map-category-filter" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] rounded-full px-3 py-2 text-xs font-arabic">
                        <option value="">{tr("كل الفئات")}</option>
                        {categories.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
                    </select>
                    <button data-testid="map-locate-btn" onClick={locate} className="bg-[var(--primary)] text-[var(--primary-fg)] rounded-full px-4 py-2 font-bold text-xs flex items-center gap-1.5 font-arabic">
                        {tr("موقعي الحالي")}
                    </button>
                </div>
            </div>
            <div className="relative h-[70vh] rounded-3xl overflow-hidden border border-[var(--border)]">
                {loading && <div className="absolute z-[1000] m-3 rounded-full bg-[var(--surface)]/90 px-3 py-2 text-xs font-arabic shadow">{tr("جاري تحميل الخريطة...")}</div>}
                {loadError && <div className="absolute z-[1000] left-1/2 -translate-x-1/2 mt-3 rounded-xl bg-red-50 text-red-700 px-3 py-2 text-xs font-arabic shadow">{loadError}</div>}
                {!loading && !loadError && safeItems.length === 0 && <div className="absolute z-[1000] left-1/2 -translate-x-1/2 mt-3 rounded-xl bg-[var(--surface)]/95 px-3 py-2 text-xs font-arabic shadow">{tr("لا توجد إعلانات بإحداثيات في هذه الدولة بعد")}</div>}
                <MapContainer center={myPos || (safeItems[0] ? [Number(safeItems[0].lat), Number(safeItems[0].lng)] : center)} zoom={myPos ? 13 : (safeItems.length ? 10 : 6)} className="w-full h-full" key={myPos ? myPos.join(",") : "default"}>
                    <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" attribution='&copy; OpenStreetMap' />
                    {myPos && <Marker position={myPos} icon={buildMyLocationIcon()}><Popup>{tr("موقعك الحالي")}</Popup></Marker>}
                    <ClusterLayer items={safeItems} onSelect={() => {}} />
                </MapContainer>
            </div>
        </div>
    );
}
