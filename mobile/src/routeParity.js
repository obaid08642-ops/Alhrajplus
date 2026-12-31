// Mobile route-parity helpers (phases 5-8 partials): user-facing
// routes the web client already calls but mobile never did. Each
// helper mirrors the web call exactly (same path/body) and is
// fire-and-forget or advisory where the web one is. Admin-only and
// SEO/HTML routes stay web-only by design (see
// docs/PHASES5-8-PARTIALS-20261231-AR.md).

function cleanId(v) {
  const s = typeof v === "string" ? v.trim() : "";
  return /^[A-Za-z0-9_-]{1,128}$/.test(s) ? s : null;
}

// Guest search signal (web SearchAndMap): /search/event accepts
// guests, unlike /users/me/search-event which needs a session.
export function reportGuestSearchEvent(api, query, countryCode) {
  const q = typeof query === "string" ? query.trim().slice(0, 200) : "";
  if (!api || q.length < 2) return Promise.resolve(false);
  const cc = typeof countryCode === "string"
    && /^[A-Za-z]{2}$/.test(countryCode)
    ? countryCode.toUpperCase() : undefined;
  return api.post("/search/event", { q, country_code: cc })
    .then(() => true).catch(() => false);
}

// Shared-link landing count (web ListingDetail ?share=): server
// dedupes per visitor; caller dedupes per mount.
export function reportShareOpen(api, shareId) {
  const id = cleanId(shareId);
  if (!api || !id) return Promise.resolve(false);
  return api.post(`/shares/${encodeURIComponent(id)}/open`, {})
    .then(() => true).catch(() => false);
}

// Advisory boost quote (web EarnedCoinsUpgradeDialog): balance and
// current boost state from the server before spending earned coins.
export async function fetchBoostQuote(api, listingId) {
  const id = cleanId(listingId);
  if (!api || !id) return null;
  try {
    const { data } = await api.get(
      `/listings/${encodeURIComponent(id)}/boost/quote`);
    if (!data || typeof data !== "object") return null;
    return {
      balance: Number.isFinite(Number(data.balance))
        ? Number(data.balance) : null,
      isBoosted: data.is_boosted === true,
      boostedUntil: typeof data.boosted_until === "string"
        ? data.boosted_until : "",
    };
  } catch (_) { return null; }
}

// Own trust badges (web TrustPage verification tab).
export async function fetchMyTrustBadges(api) {
  if (!api) return null;
  try {
    const { data } = await api.get("/trust/badges/me");
    if (!data || typeof data !== "object") return null;
    const rows = Array.isArray(data.badges) ? data.badges : [];
    return {
      tier: typeof data.tier === "string" ? data.tier.slice(0, 64) : "",
      score: Math.max(0, Math.min(100, Number(data.score) || 0)),
      badges: rows.slice(0, 20).map((b) => ({
        key: typeof b?.key === "string" ? b.key.slice(0, 64) : "",
        label: typeof b?.label_ar === "string" ? b.label_ar.slice(0, 200) : "",
        earned: b?.earned === true,
      })).filter((b) => b.key),
    };
  } catch (_) { return null; }
}

// Withdraw own job application (web MyApplicationsPage).
export async function withdrawJobApplication(api, applicationId) {
  const id = cleanId(applicationId);
  if (!api || !id) return false;
  await api.post(`/job-applications/${encodeURIComponent(id)}/withdraw`, {});
  return true;
}
