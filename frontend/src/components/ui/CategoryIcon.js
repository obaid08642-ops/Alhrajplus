// Category icons: two-tone orange vector illustration (primary +
// primary-tint, no outline) on the very-light-orange category
// background, radius 22 (brief + owner decision 2026-12-30).
//
// REPLACEABLE SET — OWNER APPROVAL PENDING: the final premium
// illustration set must be shown to the owner as an image and
// approved before generalization (batch 2). This registry is the
// swap point: replace the shape functions, keep the API. Do not
// claim this sample is the approved final set. No emoji, ever.
import React from "react";

const P = "var(--primary)";       // deep tone
const T = "var(--primary-tint)";  // light tone
const B = "var(--brand-black)";
const WHITE_STROKE = "var(--surface)";

// Each shape draws inside a 48x48 viewBox with two solid tones.
const SHAPES = {
    car: (<>
        <path d="M8 30l3.2-9.5A4 4 0 0 1 15 18h18a4 4 0 0 1 3.8 2.5L40 30v7a2 2 0 0 1-2 2h-2.5a2 2 0 0 1-2-2v-1h-19v1a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2z" fill={P} />
        <path d="M14.5 27l2.3-6h14.4l2.3 6z" fill={T} />
        <circle cx="15" cy="34" r="3.4" fill={B} /><circle cx="33" cy="34" r="3.4" fill={B} />
    </>),
    home: (<>
        <path d="M24 7l16 13h-4v17a2 2 0 0 1-2 2H14a2 2 0 0 1-2-2V20H8z" fill={P} />
        <rect x="20" y="27" width="8" height="12" rx="4" fill={T} />
        <circle cx="24" cy="21" r="3" fill={T} />
    </>),
    phone: (<>
        <rect x="15" y="6" width="18" height="36" rx="5" fill={P} />
        <rect x="18.5" y="11" width="11" height="22" rx="2" fill={T} />
        <circle cx="24" cy="37.5" r="2.2" fill={T} />
    </>),
    sofa: (<>
        <path d="M13 14a4 4 0 0 1 4-4h14a4 4 0 0 1 4 4v8h2a4 4 0 0 1 4 4v8h-5v4h-5v-4H17v4h-5v-4H7v-8a4 4 0 0 1 4-4h2z" fill={P} />
        <rect x="13" y="14" width="22" height="9" rx="3" fill={T} />
    </>),
    shirt: (<>
        <path d="M17 8l-9 7 4 6 3-2v21a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V19l3 2 4-6-9-7a7 7 0 0 1-14 0z" fill={P} />
        <path d="M17 8a7 7 0 0 0 14 0l-3.5-1.6a4.6 4.6 0 0 1-7 0z" fill={T} />
    </>),
    briefcase: (<>
        <rect x="7" y="16" width="34" height="22" rx="5" fill={P} />
        <path d="M18 16v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3h-4v-3h-4v3z" fill={T} />
        <rect x="7" y="25" width="34" height="4" fill={T} />
        <rect x="20.5" y="23.5" width="7" height="7" rx="2" fill={B} />
    </>),
    paw: (<>
        <ellipse cx="24" cy="31" rx="9" ry="7.5" fill={P} />
        <circle cx="11" cy="22" r="4" fill={T} /><circle cx="18" cy="15" r="4.4" fill={P} />
        <circle cx="30" cy="15" r="4.4" fill={P} /><circle cx="37" cy="22" r="4" fill={T} />
    </>),
    wrench: (<>
        <path d="M31 6a9 9 0 0 0-8.6 11.4L8 31.8a5 5 0 1 0 7 7l14.4-14.4A9 9 0 0 0 41 15.8l-6.2 6.2-5.6-1.5-1.5-5.6L34 9A9 9 0 0 0 31 6z" fill={P} />
        <circle cx="11.5" cy="35.5" r="2.4" fill={T} />
    </>),
    gamepad: (<>
        <path d="M14 15h20a9 9 0 0 1 8.8 11l-1.6 6.4A5 5 0 0 1 34 34.6l-3.4-3.6H17.4L14 34.6a5 5 0 0 1-7.2-2.2L5.2 26A9 9 0 0 1 14 15z" fill={P} />
        <path d="M15 21v8M11 25h8" stroke={T} strokeWidth="3.4" strokeLinecap="round" />
        <circle cx="32" cy="22" r="2.3" fill={T} /><circle cx="37" cy="27" r="2.3" fill={B} />
    </>),
    bike: (<>
        <circle cx="13" cy="33" r="7" fill="none" stroke={P} strokeWidth="4" />
        <circle cx="36" cy="33" r="7" fill="none" stroke={P} strokeWidth="4" />
        <path d="M13 33l7-13h9l7 13M20 20l4 13M29 20l-2-6h5" fill="none" stroke={T} strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" />
    </>),
    baby: (<>
        <circle cx="24" cy="17" r="8" fill={T} />
        <path d="M10 42c1.5-8 7-12 14-12s12.5 4 14 12z" fill={P} />
        <circle cx="21" cy="16" r="1.6" fill={B} /><circle cx="27" cy="16" r="1.6" fill={B} />
        <path d="M21 21a4 4 0 0 0 6 0" fill="none" stroke={B} strokeWidth="2" strokeLinecap="round" />
    </>),
    book: (<>
        <path d="M12 8h20a6 6 0 0 1 6 6v26H18a6 6 0 0 1-6-6z" fill={P} />
        <path d="M12 34a6 6 0 0 1 6-6h20v12H18a6 6 0 0 1-6-6z" fill={T} />
        <rect x="18" y="15" width="13" height="4" rx="2" fill={T} />
    </>),
    dumbbell: (<>
        <rect x="4" y="17" width="6" height="14" rx="3" fill={T} />
        <rect x="38" y="17" width="6" height="14" rx="3" fill={T} />
        <rect x="11" y="13" width="7" height="22" rx="3" fill={P} />
        <rect x="30" y="13" width="7" height="22" rx="3" fill={P} />
        <rect x="18" y="21" width="12" height="6" fill={B} />
    </>),
    leaf: (<>
        <path d="M40 8C24 8 10 18 9 34c-.2 3 1 5 4 5 16-1 27-13 27-31z" fill={P} />
        <path d="M13 36C19 26 28 17 37 12" fill="none" stroke={T} strokeWidth="3.4" strokeLinecap="round" />
    </>),
    gem: (<>
        <path d="M14 8h20l7 10-17 22L7 18z" fill={P} />
        <path d="M7 18h34M14 8l10 10L34 8M24 18v22" fill="none" stroke={T} strokeWidth="2.6" strokeLinejoin="round" />
    </>),
    tv: (<>
        <rect x="6" y="12" width="36" height="25" rx="5" fill={P} />
        <rect x="10.5" y="16.5" width="27" height="16" rx="3" fill={T} />
        <path d="M18 42h12" stroke={B} strokeWidth="4" strokeLinecap="round" />
    </>),
    watch: (<>
        <rect x="18" y="4" width="12" height="40" rx="5" fill={T} />
        <circle cx="24" cy="24" r="12" fill={P} />
        <path d="M24 17v7l5 3" fill="none" stroke={WHITE_STROKE} strokeWidth="3" strokeLinecap="round" />
    </>),
    laptop: (<>
        <rect x="11" y="10" width="26" height="20" rx="3" fill={P} />
        <rect x="14.5" y="13.5" width="19" height="13" rx="2" fill={T} />
        <path d="M7 34h34l-2.6 5H9.6z" fill={B} />
        <circle cx="24" cy="20" r="3.4" fill={P} />
    </>),
    utensils: (<>
        <path d="M15 6v9a4 4 0 0 0 4 4v23a2.5 2.5 0 0 1-5 0V19a4 4 0 0 1-4-4V6h3v8h2V6h3v8h2V6z" fill={P} transform="translate(-3 0)" />
        <path d="M33 6c4 5 5 11 2.6 16H32v20a2.5 2.5 0 0 1-5 0V6z" fill={T} />
    </>),
    ticket: (<>
        <path d="M7 15a3 3 0 0 1 3-3h28a3 3 0 0 1 3 3v5a5 5 0 0 0 0 10v3a3 3 0 0 1-3 3H10a3 3 0 0 1-3-3v-3a5 5 0 0 0 0-10z" fill={P} />
        <path d="M30 14v20" stroke={T} strokeWidth="3" strokeDasharray="3.5 4" strokeLinecap="round" />
        <path d="m17 18 1.8 3.7L23 22.3l-3 2.9.7 4.1L17 27.4l-3.7 1.9.7-4.1-3-2.9 4.2-.6z" fill={T} />
    </>),
    building: (<>
        <path d="M13 42V12a3 3 0 0 1 3-3h13a3 3 0 0 1 3 3v30z" fill={P} />
        <path d="M32 42V22h7a2 2 0 0 1 2 2v18z" fill={T} />
        <rect x="18" y="15" width="4.5" height="4.5" rx="1.2" fill={T} /><rect x="25" y="15" width="4.5" height="4.5" rx="1.2" fill={T} />
        <rect x="18" y="23" width="4.5" height="4.5" rx="1.2" fill={T} /><rect x="25" y="23" width="4.5" height="4.5" rx="1.2" fill={T} />
        <rect x="20.5" y="33" width="5" height="9" rx="2.5" fill={B} />
    </>),
    forklift: (<>
        <path d="M8 32V18h11l4 8h7v6z" fill={P} />
        <rect x="12" y="21" width="7" height="7" rx="2" fill={T} />
        <rect x="34" y="9" width="3.6" height="27" rx="1.8" fill={B} />
        <path d="M37.6 36h7v3.4h-7z" fill={T} />
        <rect x="38" y="14" width="7" height="9" rx="2" fill={T} />
        <circle cx="15" cy="37" r="4.4" fill={B} /><circle cx="28" cy="37" r="4.4" fill={B} />
        <circle cx="15" cy="37" r="1.8" fill={T} /><circle cx="28" cy="37" r="1.8" fill={T} />
    </>),
    heartPulse: (<>
        <path d="M24 41S7 30.5 7 18.6A8.6 8.6 0 0 1 24 13a8.6 8.6 0 0 1 17 5.6C41 30.5 24 41 24 41z" fill={P} />
        <path d="M11 24h8l3-6 4.5 11 3-5H37" fill="none" stroke={T} strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
    </>),
    gavel: (<>
        <rect x="21" y="5" width="17" height="8" rx="3" fill={P} transform="rotate(38 29 9)" />
        <path d="M26 15l11 15a3.4 3.4 0 1 1-5.4 4L21 19z" fill={T} />
        <rect x="7" y="38" width="24" height="4.6" rx="2.3" fill={B} />
    </>),
    bag: (<>
        <path d="M10 16h28l-2.4 24a3 3 0 0 1-3 2.6H15.4a3 3 0 0 1-3-2.6z" fill={P} />
        <path d="M17 16v-3a7 7 0 0 1 14 0v3h-4.5v-3a2.5 2.5 0 0 0-5 0v3z" fill={T} />
        <circle cx="18" cy="25" r="2" fill={T} /><circle cx="30" cy="25" r="2" fill={T} />
    </>),
    graduationCap: (<>
        <path d="M24 10 45 20 24 30 3 20z" fill={P} />
        <path d="M12 25.5V35c0 3.3 5.4 6 12 6s12-2.7 12-6v-9.5l-12 5.7z" fill={T} />
        <path d="M42 21v11" stroke={B} strokeWidth="3" strokeLinecap="round" />
        <circle cx="42" cy="35" r="2.6" fill={B} />
    </>),
    sprout: (<>
        <path d="M24 42V26" stroke={P} strokeWidth="4.4" strokeLinecap="round" />
        <path d="M24 26C24 17 17.5 11 8 11c0 10 5.5 15 16 15z" fill={T} />
        <path d="M24 22c0-8.4 6-14 15-14 0 9.4-5 14-15 14z" fill={P} />
        <path d="M12 43h24" stroke={B} strokeWidth="3.6" strokeLinecap="round" />
    </>),
    all: (<>
        <rect x="8" y="8" width="14" height="14" rx="5" fill={P} />
        <rect x="26" y="8" width="14" height="14" rx="5" fill={T} />
        <rect x="8" y="26" width="14" height="14" rx="5" fill={T} />
        <rect x="26" y="26" width="14" height="14" rx="5" fill={P} />
    </>),
};
export const CATEGORY_ICON_KEYS = Object.keys(SHAPES);
// Backend taxonomy key -> shape in this replaceable set. Unknown keys
// fall back to the "all" grid; never an emoji or a generic outline icon.
const CATEGORY_SHAPES = {
    cars: "car", realestate: "home", phones: "phone", electronics: "laptop",
    furniture: "sofa", personal: "bag", jobs: "briefcase",
    pets: "paw", livestock: "paw", services: "wrench", equipment: "forklift",
    games: "gamepad", kids: "baby", books: "book", books_courses: "graduationCap",
    sports: "dumbbell", garden: "sprout", food: "utensils",
    beauty_health: "heartPulse", business: "building", tickets_events: "ticket",
    auctions: "gavel", all: "all",
};
export function categoryShapeFor(key) {
    return CATEGORY_SHAPES[key] || "all";
}


// Registry is replaceable as one set after owner image approval.
export function registerCategoryIcons(shapes) {
    Object.assign(SHAPES, shapes || {});
}

export function CategoryIcon({ category = "all", size = 64, label, style }) {
    const shape = SHAPES[category] || SHAPES[categoryShapeFor(category)];
    return (
        <span role={label ? "img" : undefined} aria-label={label}
              aria-hidden={label ? undefined : true}
              style={{
                  display: "inline-flex", alignItems: "center",
                  justifyContent: "center", width: size, height: size,
                  borderRadius: "var(--radius-category)",
                  background: "var(--category-bg)", flex: "0 0 auto",
                  border: "1px solid color-mix(in srgb, var(--primary) 14%, transparent)",
                  boxShadow: "inset 0 1px 0 color-mix(in srgb, var(--surface) 65%, transparent), 0 6px 16px -8px color-mix(in srgb, var(--primary) 45%, transparent)",
                  ...style,
              }}>
            <svg width={size * 0.76} height={size * 0.76} viewBox="0 0 48 48"
                 aria-hidden="true">
                <ellipse cx="24" cy="44" rx="13" ry="2.4" fill="var(--primary)" opacity="0.14" />
                {shape}
            </svg>
        </span>
    );
}

export default CategoryIcon;
