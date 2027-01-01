// Demo/sample listings (listings.is_demo, migration 0020): a
// labeled sample listing, never a real offer. Every mobile
// surface that can badge or transact on a listing reads the flag
// through this one predicate so card, detail and auction panel
// can never disagree about what counts as a sample.
//
// The wire value is the integer 1 (D1 column); `true` is accepted
// for payloads that project the flag as a boolean. Anything else
// (0, "1", "true", null, missing) is NOT a sample: a malformed
// flag must never silently disable phone/offer/bid on a real listing,
// and only a server-stamped 1/true may label one a sample.
export function isDemoListing(listing) {
  if (!listing || typeof listing !== "object" || Array.isArray(listing)) {
    return false;
  }
  let flag;
  try { flag = listing.is_demo; } catch (_) { return false; }
  return flag === 1 || flag === true;
}
