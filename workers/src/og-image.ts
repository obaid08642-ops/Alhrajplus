// Stamped og:image path for server-rendered SEO/share surfaces
// (post-753 audit). The zone edge-cache rule stores png responses
// for 30 days with override_origin, so an unstamped
// /og-image.png kept serving the pre-logo image from some PoPs
// after the logo replacement (proven live in the post-752 audit;
// the frontend build stamps its HTML/runtime references with the
// content hash in frontend/scripts/stamp-static-assets.mjs).
// Workers cannot read the frontend build, so the stamp is pinned
// here: it MUST equal the first 12 hex chars of sha256 of
// frontend/public/og-image.png, and a frontend test
// (post753Audit.test.js) fails if the image changes without this
// constant being updated with it.
export const OG_IMAGE_PATH = '/og-image.png?v=c9134145cadb';
